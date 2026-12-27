import mongoose from 'mongoose';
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
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid subject ID' }, { status: 400 });
        }
        const rawBody = await request.json();
        const body = pickAllowedFields<Record<string, any>>(rawBody, [
            'name', 'slug', 'description', 'icon', 'color',
            'level', 'alignments', 'coverImage', 'isRestricted', 'status'
        ]);

        // Only update slug when explicitly supplied — never silently break existing URLs on rename
        if (typeof body.slug === 'string' && body.slug.trim()) {
            body.slug = body.slug.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        } else {
            delete body.slug;
        }

        await dbConnect();
        const existingSubject = await Subject.findById(id).select('slug').lean();
        if (!existingSubject) return NextResponse.json({ error: 'Subject not found' }, { status: 404 });

        const subject = await Subject.findByIdAndUpdate(id, body, { new: true }).lean();
        if (!subject) return NextResponse.json({ error: 'Subject not found' }, { status: 404 });

        revalidatePath('/courses');
        revalidatePath('/courses/all');
        if (existingSubject.slug && existingSubject.slug !== subject.slug) {
            revalidatePath(`/courses/${existingSubject.slug}`, 'layout');
        }
        revalidatePath(`/courses/${subject.slug}`, 'layout');
        revalidatePath('/');

        return NextResponse.json({ ...subject, _id: subject._id.toString() });
    } catch (error: any) {
        if (error.code === 11000) {
            return NextResponse.json({ error: 'Subject slug or name must be unique.' }, { status: 409 });
        }
        console.error('PATCH /api/writers-hub/subjects/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to update subject' }, { status: 500 });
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
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid subject ID' }, { status: 400 });
        }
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
    } catch (error) {
        console.error('DELETE /api/writers-hub/subjects/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to delete subject' }, { status: 500 });
    }
}
