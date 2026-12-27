import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Note from '@/models/Note';
import Subject from '@/models/Subject';
import Notification from '@/models/Notification';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidatePath } from 'next/cache';
import { pickAllowedFields } from '@/lib/security';

// GET single note (staff or author only; public readers use /courses & /api/courses/lesson-access)
export async function GET(
    _request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session || !user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid note ID' }, { status: 400 });
        }
        await dbConnect();
        const note = await Note.findById(id).populate('subject', 'status').lean();
        if (!note) return NextResponse.json({ error: 'Note not found' }, { status: 404 });

        const roles: string[] = Array.isArray(user?.roles) ? user.roles : [];
        const isStaff = roles.some((r) => ['ADMIN', 'SUPER_ADMIN', 'WRITER'].includes(String(r).toUpperCase()));
        const isAuthor = note.author?.toString() === user.id;

        if (!isStaff && !isAuthor) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        return NextResponse.json(note);
    } catch (error) {
        console.error('GET /api/writers-hub/notes/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to fetch note' }, { status: 500 });
    }
}

// PATCH - edit note
export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { id } = await params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid note ID' }, { status: 400 });
        }
        await dbConnect();

        const note = await Note.findById(id);
        if (!note) return NextResponse.json({ error: 'Note not found' }, { status: 404 });

        const isSuperOrAdmin = user?.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r));
        const isAuthor = Boolean(note.author && note.author.toString() === user.id);

        if (!isSuperOrAdmin && !isAuthor) {
            return NextResponse.json({ error: 'Unauthorized: You can only edit your own notes.' }, { status: 403 });
        }

        const rawBody = await request.json();
        const allowedNoteFields = isSuperOrAdmin
            ? ([
                'title', 'slug', 'excerpt', 'content', 'contentJson',
                'subject', 'chapter', 'order', 'language', 'image',
                'tags', 'featured', 'status', 'scheduledPublishDate',
                'isFreePreview', 'isRestricted', 'resources',
                'seoTitle', 'seoDescription', 'canonicalUrl', 'ogImage', 'noindex'
            ] as const)
            : ([
                'title', 'slug', 'excerpt', 'content', 'contentJson',
                'subject', 'chapter', 'order', 'language', 'image',
                'tags', 'resources',
                'seoTitle', 'seoDescription', 'canonicalUrl', 'ogImage', 'noindex'
            ] as const);
        const body = pickAllowedFields<Record<string, any>>(rawBody, allowedNoteFields);

        if (!isSuperOrAdmin && rawBody?.status !== undefined) {
            const requestedStatus = String(rawBody.status);
            if (requestedStatus === 'draft' || requestedStatus === 'pending_approval') {
                body.status = requestedStatus;
            }
        }

        // Recalculate read time if content changes
        if (body.content || body.contentJson) {
            let plainText = '';
            if (body.contentJson) {
                const getText = (node: any): string => {
                    if (node.type === 'text') return node.text || '';
                    if (node.content && Array.isArray(node.content)) {
                        return node.content.map(getText).join(' ');
                    }
                    return '';
                };
                plainText = getText(body.contentJson);
            } else if (body.content) {
                plainText = body.content.replace(/<[^>]*>/g, ' ');
            }
            const words = plainText.trim().split(/\s+/).length;
            body.readTime = `${Math.ceil(words / 200)} min read`;
        }

        const finalNote = await Note.findByIdAndUpdate(id, body, { new: true });

        // Auto-broadcast if note was just published
        const wasPublished = note.status === 'published';
        const isPublishingNow = body.status === 'published';
        if (!wasPublished && isPublishingNow) {
            try {
                const subjectDoc = await Subject.findById(finalNote.subject);
                const subjectName = subjectDoc ? subjectDoc.name : 'a Course';
                const subjectSlug = subjectDoc ? subjectDoc.slug : 'unknown';

                await Notification.create({
                    type: 'NEW_COURSE',
                    recipient: null, // Global
                    title: `New Note in ${subjectName}`,
                    message: finalNote.title,
                    link: `/courses/${subjectSlug}/${finalNote.slug}`
                });
            } catch (notifError) {
                console.error("Failed to auto-broadcast note notification:", notifError);
            }
        }

        revalidatePath('/writers-hub/notes');
        revalidatePath('/courses');
        revalidatePath('/courses/all');
        revalidatePath('/');
        if (finalNote?.subject) {
            const subj = await Subject.findById(finalNote.subject).select('slug').lean();
            if (subj?.slug) {
                revalidatePath(`/courses/${subj.slug}`, 'layout');
                revalidatePath(`/courses/${subj.slug}/${finalNote.slug}`);
            }
        }
        return NextResponse.json(finalNote);
    } catch (error) {
        console.error('PATCH /api/writers-hub/notes/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to update note' }, { status: 500 });
    }
}

// DELETE note
export async function DELETE(
    _request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { id } = await params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid note ID' }, { status: 400 });
        }
        await dbConnect();

        const note = await Note.findById(id);
        if (!note) return NextResponse.json({ error: 'Note not found' }, { status: 404 });

        const isSuperOrAdmin = user?.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r));
        const isAuthor = Boolean(note.author && note.author.toString() === user.id);

        if (!isSuperOrAdmin && !isAuthor) {
            return NextResponse.json({ error: 'Unauthorized: You can only delete your own notes.' }, { status: 403 });
        }

        await Note.findByIdAndDelete(id);

        revalidatePath('/writers-hub/notes');
        revalidatePath('/courses');
        revalidatePath('/courses/all');
        revalidatePath('/');
        if (note.subject) {
            const subj = await Subject.findById(note.subject).select('slug').lean();
            if (subj?.slug) {
                revalidatePath(`/courses/${subj.slug}`, 'layout');
                revalidatePath(`/courses/${subj.slug}/${note.slug}`);
            }
        }
        return NextResponse.json({ message: 'Note deleted' });
    } catch (error) {
        console.error('DELETE /api/writers-hub/notes/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to delete note' }, { status: 500 });
    }
}
