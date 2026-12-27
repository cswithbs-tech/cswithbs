import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import User from '@/models/User';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { cleanupDeletedUserData } from '@/lib/userCleanup';

export async function DELETE() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const user = session.user as { id?: string; roles?: string[] };
    const userId = user.id;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return NextResponse.json({ error: 'Invalid user session' }, { status: 400 });
    }

    const roles = Array.isArray(user.roles) ? user.roles : [];
    if (roles.some((r) => String(r).toUpperCase() === 'SUPER_ADMIN')) {
      return NextResponse.json(
        { error: 'Super Admin accounts cannot be self-deleted directly.' },
        { status: 403 }
      );
    }

    await dbConnect();
    // Run cleanup FIRST so any transient failure leaves the user record intact and retryable
    await cleanupDeletedUserData(userId);
    const deleted = await User.findByIdAndDelete(userId);
    if (!deleted) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    return NextResponse.json({ message: 'Account deleted successfully' });
  } catch (error: unknown) {
    console.error('DELETE /api/user/delete failed:', error);
    return NextResponse.json({ error: 'Failed to delete account' }, { status: 500 });
  }
}
