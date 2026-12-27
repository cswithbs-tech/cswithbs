import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Comment from '@/models/Comment';
import '@/models/User';
import Post from '@/models/Post';
import Setting from '@/models/Setting';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { getClientIp, PayloadTooLargeError, readBodyWithinLimit } from '@/lib/security';
import { checkSharedRateLimit } from '@/lib/rate-limit';
import { normalizeRoles } from '@/lib/authz';
import { buildPublishedFilter } from '@/lib/publication';

function serializeComment(comment: Record<string, unknown>) {
  const rawAuthor = comment.author;
  const authorObj =
    rawAuthor && typeof rawAuthor === 'object'
      ? (rawAuthor as { _id?: unknown; name?: unknown; image?: unknown; roles?: unknown })
      : null;

  return {
    ...comment,
    author: authorObj
      ? {
          ...(authorObj._id ? { _id: String(authorObj._id) } : {}),
          name:
            typeof authorObj.name === 'string' && authorObj.name.trim()
              ? authorObj.name
              : 'Deleted User',
          image: typeof authorObj.image === 'string' ? authorObj.image : '',
          roles: normalizeRoles({ roles: authorObj.roles }),
        }
      : {
          name: 'Deleted User',
          image: '',
          roles: [] as string[],
        },
  };
}

const DEFAULT_COMMENTS_LIMIT = 20;
const MAX_COMMENTS_LIMIT = 50;

// GET Comments for a Post (paginated)
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const postId = searchParams.get('postId');

    if (!postId || !mongoose.Types.ObjectId.isValid(postId)) {
      return NextResponse.json({ error: 'Valid Post ID required' }, { status: 400 });
    }

    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const rawLimit = Number.parseInt(
      searchParams.get('limit') || String(DEFAULT_COMMENTS_LIMIT),
      10
    );
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(rawLimit, MAX_COMMENTS_LIMIT)
        : DEFAULT_COMMENTS_LIMIT;

    await dbConnect();

    const isPostLive = await Post.exists({ _id: postId, ...buildPublishedFilter() });
    if (!isPostLive) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }

    const filter = { post: postId, status: 'approved' };

    const [comments, total] = await Promise.all([
      Comment.find(filter)
        .populate('author', 'name image roles')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Comment.countDocuments(filter),
    ]);

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    return NextResponse.json({
      comments: comments.map((c) => serializeComment(c as Record<string, unknown>)),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
    });
  } catch (error) {
    console.error('GET /api/comments failed:', error);
    return NextResponse.json({ error: 'Failed to load comments' }, { status: 500 });
  }
}

// POST New Comment
export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = (session.user as { id?: string })?.id;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const ip = getClientIp(req);
    const [userRl, ipRl] = await Promise.all([
      checkSharedRateLimit(`comment:${userId}`, 10, 5 * 60 * 1000),
      checkSharedRateLimit(`comment-ip:${ip}`, 30, 5 * 60 * 1000),
    ]);
    if (!userRl.allowed || !ipRl.allowed) {
      const retryAfter = Math.max(userRl.retryAfterSeconds, ipRl.retryAfterSeconds);
      return NextResponse.json(
        { error: 'Too many comments. Please wait a few minutes.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } },
      );
    }

    const contentLengthHeader = req.headers.get('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > 16 * 1024) {
        return NextResponse.json({ error: 'Comment payload is too large.' }, { status: 413 });
      }
    }

    let rawBody: Uint8Array;
    try {
      rawBody = await readBodyWithinLimit(req, 16 * 1024);
    } catch (readErr) {
      if (readErr instanceof PayloadTooLargeError) {
        return NextResponse.json({ error: 'Comment payload is too large.' }, { status: 413 });
      }
      return NextResponse.json({ error: 'Failed to read request body.' }, { status: 400 });
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(Buffer.from(rawBody).toString('utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 });
    }
    const content = typeof body?.content === 'string' ? body.content.trim().slice(0, 2000) : '';
    const postId = typeof body?.postId === 'string' ? body.postId.trim() : '';

    if (!content || !postId || !mongoose.Types.ObjectId.isValid(postId)) {
      return NextResponse.json({ error: 'Valid content and Post ID required' }, { status: 400 });
    }

    await dbConnect();

    // 1. Check Global Comments Toggle
    const commSetting = await Setting.findOne({ key: 'comments_enabled' });
    if (commSetting && commSetting.value === false) {
      return NextResponse.json({ error: 'Comments are globally disabled' }, { status: 403 });
    }

    // 2. Check Post Existence, Published Status & Auto-Close Days
    const now = new Date();
    const post = await Post.findOne({
      _id: postId,
      $or: [
        { status: 'published' },
        { status: 'scheduled', scheduledPublishDate: { $lte: now } },
      ],
    }).select('createdAt').lean();
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }

    const ageSetting = await Setting.findOne({ key: 'auto_close_days' });
    const autoCloseDays = parseInt(String(ageSetting?.value ?? '0'), 10);

    if (Number.isFinite(autoCloseDays) && autoCloseDays > 0) {
      const postDate = new Date(post.createdAt);
      const diffDays = Math.ceil(Math.abs(now.getTime() - postDate.getTime()) / (1000 * 60 * 60 * 24));
      if (diffDays > autoCloseDays) {
        return NextResponse.json({ error: 'Comments on this post are closed' }, { status: 403 });
      }
    }

    const newComment = await Comment.create({
      content,
      post: postId,
      author: userId,
    });

    await newComment.populate('author', 'name image roles');

    return NextResponse.json(
      serializeComment(newComment.toObject() as unknown as Record<string, unknown>),
      { status: 201 }
    );
  } catch (error) {
    console.error('POST /api/comments failed:', error);
    return NextResponse.json({ error: 'Failed to post comment' }, { status: 500 });
  }
}
