import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Setting from '@/models/Setting';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidatePath, revalidateTag } from 'next/cache';

export const dynamic = 'force-dynamic';

export async function GET() {
  await dbConnect();
  try {
    // Return all settings as an object { key: { value, updatedBy, updatedAt } }
    const settings = await Setting.find({});
    const formatted = settings.reduce((acc: any, curr: any) => {
      acc[curr.key] = {
        value: curr.value,
        updatedBy: curr.updatedBy,
        updatedAt: curr.updatedAt,
      };
      return acc;
    }, {});
    
    // Default maintenance to false if not present
    if (formatted.maintenance_mode === undefined) {
        formatted.maintenance_mode = { value: false };
    }

    return NextResponse.json(formatted);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    const userRoles = (session?.user as any)?.roles || [];
    const hasAdminRole = Array.isArray(userRoles) ? userRoles.some((r) => ['ADMIN', 'SUPER_ADMIN', 'admin', 'super_admin'].includes(r)) : ['admin', 'super_admin'].includes(userRoles);
    if (!session || !hasAdminRole) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const body = await req.json();
    const { key, value } = body;

    if (!key) {
        return NextResponse.json({ error: 'Key is required' }, { status: 400 });
    }

    await dbConnect();
    
    const updatedSetting = await Setting.findOneAndUpdate(
      { key },
      { value, updatedBy: session.user?.name || session.user?.email },
      { upsert: true, new: true }
    );

    // BUST CACHE
    revalidateTag('site-settings', { expire: 0 });
    revalidatePath("/", "layout"); // Revalidate Root Layout
    revalidatePath("/admin", "layout"); // Revalidate Admin Layout


    return NextResponse.json(updatedSetting);
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to update setting' }, { status: 500 });
  }
}
