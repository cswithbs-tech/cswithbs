import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Toast from '@/models/Toast';

export const revalidate = 300; // Edge-cache active toasts for 5 minutes

export async function GET() {
  try {
    await dbConnect();

    const activeToasts = await Toast.find({ isActive: true })
      .sort({ createdAt: -1 })
      .lean();

    return NextResponse.json(activeToasts);
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
