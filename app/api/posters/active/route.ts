import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Poster from '@/models/Poster';

export const revalidate = 300; // Cache for 5 minutes

export async function GET() {
  if (process.env.SKIP_DB_STATIC_PARAMS === 'true') {
    return NextResponse.json(null, { status: 200 });
  }
  try {
    await dbConnect();
    
    // Fetch the most recently created active poster
    const activePoster = await Poster.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    
    if (!activePoster) {
      return NextResponse.json(null, { status: 200 });
    }

    return NextResponse.json(activePoster);
  } catch (error) {
    console.error('GET /api/posters/active failed:', error);
    return NextResponse.json({ error: 'Failed to load active poster' }, { status: 500 });
  }
}
