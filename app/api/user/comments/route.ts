import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Comment from '@/models/Comment';
import Post from '@/models/Post'; // Required for population
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await dbConnect();
    
    // Fetch comments by this user, sorted by newest
    const comments = await Comment.find({ author: (session.user as any).id })
                                  .populate('post', 'title slug')
                                  .sort({ createdAt: -1 });

    return NextResponse.json(comments);
  } catch (error) {
    console.error('GET /api/user/comments failed:', error);
    return NextResponse.json({ error: 'Failed to load comments' }, { status: 500 });
  }
}
