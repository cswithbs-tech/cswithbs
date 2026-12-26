import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Comment from '@/models/Comment';
import User from '@/models/User';
import Post from '@/models/Post';
import Setting from '@/models/Setting';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { checkRateLimit } from '@/lib/security';

// GET Comments for a Post
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const postId = searchParams.get('postId');

    if (!postId) {
        return NextResponse.json({ error: 'Post ID required' }, { status: 400 });
    }

    await dbConnect();
    const comments = await Comment.find({ post: postId, status: 'approved' })
                                  .populate('author', 'name image role')
                                  .sort({ createdAt: -1 });

    return NextResponse.json(comments);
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
    const rl = checkRateLimit(`comment:${userId}`, 10, 5 * 60 * 1000);
    if (!rl.allowed) {
        return NextResponse.json({ error: 'Too many comments. Please wait a few minutes.' }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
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
    const autoCloseDays = parseInt(ageSetting?.value || "0");

    if (autoCloseDays > 0) {
        const postDate = new Date(post.createdAt);
        const diffDays = Math.ceil(Math.abs(now.getTime() - postDate.getTime()) / (1000 * 60 * 60 * 24));
        if (diffDays > autoCloseDays) {
            return NextResponse.json({ error: 'Comments on this post are closed' }, { status: 403 });
        }
    }
    
    const newComment = await Comment.create({
        content,
        post: postId,
        author: userId
    });
    
    await newComment.populate('author', 'name image role');

    return NextResponse.json(newComment, { status: 201 });
  } catch (error) {
    console.error('POST /api/comments failed:', error);
    return NextResponse.json({ error: 'Failed to post comment' }, { status: 500 });
  }
}
