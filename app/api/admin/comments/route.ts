import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Comment from '@/models/Comment';
import '@/models/Post';
import '@/models/User';
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";

function isModerator(session: any): boolean {
  if (!session?.user) return false;
  const user = session.user as any;
  const roles: string[] = Array.isArray(user.roles)
    ? user.roles
    : user.role
    ? [user.role]
    : [];
  return roles.some((r) =>
    ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'WRITER'].includes(String(r).toUpperCase())
  );
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!isModerator(session)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    await dbConnect();

    const comments = await Comment.find({})
      .populate('author', 'name image email')
      .populate('post', 'title slug')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    return NextResponse.json(comments);
  } catch (error) {
    console.error('Failed to fetch comments:', error);
    return NextResponse.json({ error: 'Failed to fetch comments' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!isModerator(session)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) return NextResponse.json({ error: 'ID required' }, { status: 400 });

    await dbConnect();
    await Comment.findByIdAndDelete(id);

    return NextResponse.json({ message: 'Comment deleted' });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to delete' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!isModerator(session)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const { id, status } = await req.json();

    if (!id || !status) {
      return NextResponse.json({ error: 'ID and Status required' }, { status: 400 });
    }

    await dbConnect();
    const updated = await Comment.findByIdAndUpdate(id, { status }, { new: true });

    return NextResponse.json(updated);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
  }
}
