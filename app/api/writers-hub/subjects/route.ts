import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Subject from '@/models/Subject';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import Notification from '@/models/Notification';
import { revalidatePath } from 'next/cache';
import { pickAllowedFields } from '@/lib/security';

// GET - list subjects (staff see all; public callers see published only)
export async function GET() {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as { roles?: string[] } | undefined;
        const isStaff = Array.isArray(user?.roles) && user.roles.some((r) =>
            ['ADMIN', 'SUPER_ADMIN', 'WRITER'].includes(String(r).toUpperCase())
        );

        await dbConnect();
        const filter = isStaff ? {} : { status: 'published' };
        const subjects = await Subject.find(filter).sort({ name: 1 }).lean();
        return NextResponse.json(
            subjects.map((s: any) => ({ ...s, _id: s._id.toString() }))
        );
    } catch {
        return NextResponse.json({ error: 'Failed to fetch subjects' }, { status: 500 });
    }
}

// POST - create new subject (admin/super_admin only)
export async function POST(request: Request) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const isSuperOrAdmin = user?.roles?.some((r: string) =>
            ['ADMIN', 'SUPER_ADMIN'].includes(r)
        );
        if (!isSuperOrAdmin) {
            return NextResponse.json({ error: 'Only admins can create subjects.' }, { status: 403 });
        }

        const rawBody = await request.json();
        const body = pickAllowedFields<Record<string, any>>(rawBody, [
            'name', 'slug', 'description', 'icon', 'color', 'coverImage',
            'level', 'status', 'order', 'isRestricted', 'isVisible', 'category',
            'seoTitle', 'seoDescription',
        ]);
        if (!body.name) {
            return NextResponse.json({ error: 'Subject name is required.' }, { status: 400 });
        }

        // Auto-generate slug from name
        const slug = body.slug || body.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

        await dbConnect();
        const subject = await Subject.create({ ...body, slug });

        // Only broadcast a global notification when the subject is actually published
        if (subject.status === 'published') {
            try {
                await Notification.create({
                    type: 'NEW_COURSE',
                    recipient: null, // Global
                    title: `New Course Added: ${subject.name}`,
                    message: subject.description || 'We just launched a brand new course! Check it out.',
                    link: `/courses/${subject.slug}`,
                });
            } catch (notifError) {
                console.error("Failed to auto-broadcast subject notification:", notifError);
            }
        }

        revalidatePath('/courses');
        revalidatePath('/courses/all');
        revalidatePath('/');
        return NextResponse.json({ ...subject.toObject(), _id: subject._id.toString() }, { status: 201 });
    } catch (error: any) {
        if (error.code === 11000) {
            return NextResponse.json({ error: 'Subject name must be unique.' }, { status: 409 });
        }
        console.error('POST /api/writers-hub/subjects failed:', error);
        return NextResponse.json({ error: 'Failed to create subject' }, { status: 500 });
    }
}
