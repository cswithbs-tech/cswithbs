import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Comment from '@/models/Comment';
import '@/models/Post';
import '@/models/User';
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";

import { isAdmin } from "@/lib/authz";

function isModerator(session: { user?: unknown } | null): boolean {
  return isAdmin(session?.user as { roles?: unknown; role?: unknown } | undefined);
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

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Valid ID required' }, { status: 400 });
    }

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

    const body = await req.json().catch(() => ({}));
    const id = typeof body?.id === 'string' ? body.id : '';
    const status = typeof body?.status === 'string' ? body.status : '';
    const ALLOWED_COMMENT_STATUSES = new Set(['approved', 'pending', 'rejected', 'spam']);

    if (!id || !mongoose.Types.ObjectId.isValid(id) || !ALLOWED_COMMENT_STATUSES.has(status)) {
      return NextResponse.json({ error: 'Valid ID and Status required' }, { status: 400 });
    }

    await dbConnect();
    const updated = await Comment.findByIdAndUpdate(id, { status }, { new: true });

    return NextResponse.json(updated);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
  }
}
