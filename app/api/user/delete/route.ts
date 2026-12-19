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
    if (!userId) {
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
    await Promise.all([
      User.findByIdAndDelete(userId),
      cleanupDeletedUserData(userId),
    ]);

    return NextResponse.json({ message: 'Account deleted successfully' });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to delete account';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
