import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Post from '@/models/Post';
import Notification from '@/models/Notification';

import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidateBlogCaches } from '@/lib/cache-invalidation';

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as any;
    
    // Authorization Check: Must be editor, admin, or super_admin
    const allowedRoles = ['editor', 'admin', 'super_admin'];
    if (!session || !user?.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN', 'WRITER'].includes(r))) {
        return NextResponse.json({ error: 'Unauthorized: You must be an Editor or Admin to create posts' }, { status: 403 });
    }

    const body = await request.json();
    await dbConnect();

    // Validation based on Status
    if (!body.title || !body.slug) {
        return NextResponse.json({ error: 'Title and Slug are required, even for drafts.' }, { status: 400 });
    }

    const isSuperOrAdmin = user?.roles?.includes('ADMIN') || user?.roles?.includes('SUPER_ADMIN');
    if (body.status === 'published' || body.status === 'scheduled') {
        if (!isSuperOrAdmin) {
            body.status = 'pending_approval';
        }
    }

    if (body.status === 'published') {
        if (!body.excerpt || !body.content || !body.image) {
             return NextResponse.json({ error: 'Published posts require Content, Excerpt, and a Featured Image.' }, { status: 400 });
        }
    }

    if (body.status === 'scheduled') {
        if (!body.scheduledPublishDate) {
             return NextResponse.json({ error: 'Scheduled posts require a date.' }, { status: 400 });
        }
        // Scheduled posts must be valid enough to publish automatically later,
        // so we enforce the same rules as 'published' usually.
        if (!body.excerpt || !body.content || !body.image) {
             return NextResponse.json({ error: 'Scheduled posts require Content, Excerpt, and a Featured Image (to be ready for auto-publish).' }, { status: 400 });
        }
    }

    // Use Real User ID for Reference
    // Super Admin & Admin can assign author, otherwise defaults to current user
    const authorId = ((user.roles?.includes('SUPER_ADMIN') || user.roles?.includes('ADMIN')) && body.author) 
        ? body.author 
        : user.id;
    
    // Calculate read time
    let plainText = "";
    if (body.contentJson) {
        // Extract text from JSON
        const getText = (node: any): string => {
            if (node.type === 'text') return node.text || '';
            if (node.content && Array.isArray(node.content)) {
                return node.content.map(getText).join(' ');
            }
            return '';
        };
        plainText = getText(body.contentJson);
    } else if (body.content) {
        // Fallback: Strip HTML
        plainText = body.content.replace(/<[^>]*>/g, ' ');
    }

    const words = plainText.trim().split(/\s+/).length;
    const readTimeVal = words > 0
        ? `${Math.ceil(words / 200)} min read`
        : '1 min read';

    const isPrivilegedAuthor = Boolean(user.roles?.includes('SUPER_ADMIN') || user.roles?.includes('ADMIN'));
    const allowedPostFields = isPrivilegedAuthor
        ? [
            'title', 'slug', 'excerpt', 'content', 'contentJson',
            'category', 'image', 'tags', 'featured', 'status',
            'scheduledPublishDate', 'seoTitle', 'seoDescription',
            'canonicalUrl', 'ogImage', 'noindex', 'isRestricted', 'isFreePreview',
        ]
        : [
            'title', 'slug', 'excerpt', 'content', 'contentJson',
            'category', 'image', 'tags', 'status', 'scheduledPublishDate',
            'seoTitle', 'seoDescription', 'canonicalUrl', 'ogImage', 'noindex',
        ];
    const safePostData: Record<string, unknown> = {};
    for (const key of allowedPostFields) {
        if (body[key] !== undefined) {
            safePostData[key] = body[key];
        }
    }
    if (!isPrivilegedAuthor && safePostData.status === 'published') {
        safePostData.status = 'pending_approval';
    }

    const newPost = await Post.create({
        ...safePostData,
        author: authorId,
        readTime: readTimeVal
    });

    // Auto-broadcast Notification if published immediately
    if (body.status === 'published') {
        try {
            await Notification.create({
                type: 'NEW_BLOG',
                recipient: null, // Global broadcast
                title: `New Post: ${newPost.title}`,
                message: newPost.excerpt || 'Check out our latest blog post!',
                link: `/blog/${newPost.slug}`
            });
        } catch (notifError) {
            console.error("Failed to auto-broadcast post notification:", notifError);
        }
    }

    // BUST CACHE
    revalidateBlogCaches({ slugs: [newPost.slug] });

    return NextResponse.json(newPost, { status: 201 });
  } catch (error: any) {
    // Handle duplicate slug error
    if (error.code === 11000) {
        return NextResponse.json({ error: 'Slug must be unique' }, { status: 409 });
    }
    console.error('POST /api/posts failed:', error);
    return NextResponse.json({ error: 'Failed to create post' }, { status: 500 });
  }
}
