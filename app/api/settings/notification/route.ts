import { NextResponse } from 'next/server';
import { getSiteSettings } from '@/lib/settings';

export const revalidate = 300; // Cache notification settings at the edge for 5 minutes

export async function GET() {
  try {
    const config = await getSiteSettings();

    return NextResponse.json({
        active: Boolean(config.general_notification_active),
        message: (config.general_notification as string) || '',
        type: (config.general_notification_type as string) || 'info',
        id: (config.general_notification_id as string) || '0'
    });
  } catch (error) {
    return NextResponse.json({ active: false, error: 'Failed' }, { status: 500 });
  }
}
