import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Subject from '@/models/Subject';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { pickAllowedFields } from '@/lib/security';
import { revalidatePath } from 'next/cache';
import Chapter from '@/models/Chapter';
import Note from '@/models/Note';

export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const isSuperOrAdmin = user?.roles?.some((r: string) =>
            ['ADMIN', 'SUPER_ADMIN'].includes(r)
        );
        if (!isSuperOrAdmin) {
            return NextResponse.json({ error: 'Only admins can update subjects.' }, { status: 403 });
        }

        const { id } = await params;
        const rawBody = await request.json();
        const body = pickAllowedFields<Record<string, any>>(rawBody, [
            'name', 'slug', 'description', 'icon', 'color',
            'level', 'alignments', 'coverImage', 'isRestricted', 'status'
        ]);
        
        if (body.name) {
            body.slug = body.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        }

        await dbConnect();
        const subject = await Subject.findByIdAndUpdate(id, body, { new: true }).lean();
        
        if (!subject) return NextResponse.json({ error: 'Subject not found' }, { status: 404 });

        revalidatePath('/courses');
        revalidatePath('/courses/all');
        revalidatePath(`/courses/${subject.slug}`, 'layout');
        revalidatePath('/');

        return NextResponse.json({ ...subject, _id: subject._id.toString() });
    } catch (error: any) {
        if (error.code === 11000) {
            return NextResponse.json({ error: 'Subject name must be unique.' }, { status: 409 });
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}


export async function DELETE(
    _request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const isSuperOrAdmin = user?.roles?.some((r: string) =>
            ['ADMIN', 'SUPER_ADMIN'].includes(r)
        );
        if (!isSuperOrAdmin) {
            return NextResponse.json({ error: 'Only admins can delete subjects.' }, { status: 403 });
        }

        const { id } = await params;
        await dbConnect();

        const [chapterCount, noteCount] = await Promise.all([
            Chapter.countDocuments({ subject: id }),
            Note.countDocuments({ subject: id }),
        ]);
        if (chapterCount > 0 || noteCount > 0) {
            return NextResponse.json(
                { error: `Cannot delete course while it has ${chapterCount} chapters and ${noteCount} notes.` },
                { status: 400 }
            );
        }

        const deleted = await Subject.findByIdAndDelete(id).lean();
        if (deleted) {
            revalidatePath('/courses');
            revalidatePath('/courses/all');
            revalidatePath(`/courses/${(deleted as any).slug}`, 'layout');
            revalidatePath('/');
        }

        return NextResponse.json({ message: 'Subject deleted' });
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
