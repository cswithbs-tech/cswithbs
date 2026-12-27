import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Toast from '@/models/Toast';

export const revalidate = 300; // Edge-cache active toasts for 5 minutes

export async function GET() {
  if (process.env.SKIP_DB_STATIC_PARAMS === 'true') {
    return NextResponse.json([]);
  }
  try {
    await dbConnect();

    const activeToasts = await Toast.find({ isActive: true })
      .sort({ createdAt: -1 })
      .lean();

    return NextResponse.json(activeToasts);
  } catch (error) {
    console.error('GET /api/toasts/active failed:', error);
    return NextResponse.json({ error: 'Failed to load active toasts' }, { status: 500 });
  }
}
