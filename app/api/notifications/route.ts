import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Notification from '@/models/Notification';
import User from '@/models/User';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await dbConnect();
    const userId = (session.user as { id?: string }).id;

    // Lean read with Set lookup for O(1) read checks
    const user = (await User.findById(userId)
      .select("readNotifications hiddenNotifications")
      .lean()) as {
      readNotifications?: Array<{ toString(): string }>;
      hiddenNotifications?: Array<{ toString(): string }>;
    } | null;

    const readIdSet = new Set((user?.readNotifications || []).map((id) => id.toString()));
    const hiddenIds = (user?.hiddenNotifications || []).map((id) => id.toString());

    const notifications = await Notification.find({
      _id: { $nin: hiddenIds },
      $or: [{ recipient: null }, { recipient: userId }],
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    let unreadCount = 0;
    const formatted = notifications.map((doc) => {
      const id = String(doc._id);
      const isRead = readIdSet.has(id);
      if (!isRead) unreadCount += 1;
      return {
        ...doc,
        _id: id,
        isRead,
      };
    });

    return NextResponse.json(
      { notifications: formatted, unreadCount },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error('GET /api/notifications failed:', error);
    return NextResponse.json({ error: 'Failed to load notifications' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { notificationId } = await req.json();
    if (!notificationId) {
      return NextResponse.json({ error: 'Missing notificationId' }, { status: 400 });
    }

    await dbConnect();
    const userId = (session.user as any).id;

    // Add this notification ID to the user's readNotifications array if not already present
    await User.findByIdAndUpdate(userId, {
      $addToSet: { readNotifications: notificationId }
    });

    return NextResponse.json({ message: 'Marked as read' });
  } catch (error) {
    console.error('PATCH /api/notifications failed:', error);
    return NextResponse.json({ error: 'Failed to update notification' }, { status: 500 });
  }
}
