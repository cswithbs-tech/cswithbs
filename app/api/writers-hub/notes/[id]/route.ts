import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Note from '@/models/Note';
import Subject from '@/models/Subject';
import Chapter from '@/models/Chapter';
import Notification from '@/models/Notification';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidateCourseCaches } from '@/lib/cache-invalidation';
import { pickAllowedFields } from '@/lib/security';
import { evaluateLessonPublishChecklist, type LessonJsonNode, type LessonResourceLike } from '@/lib/lesson-preview';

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

        // Validate resulting subject & chapter placement after merging with old document
        const oldSubjectId = note.subject ? String(note.subject) : '';
        const oldChapterId = note.chapter ? String(note.chapter) : '';
        const nextSubjectId =
            body.subject !== undefined ? String(body.subject || '').trim() : oldSubjectId;
        const chapterProvided = 'chapter' in body;
        const nextChapterId = chapterProvided
            ? body.chapter === null || body.chapter === undefined || String(body.chapter).trim() === ''
                ? ''
                : String(body.chapter).trim()
            : oldChapterId;

        if (!nextSubjectId || !mongoose.Types.ObjectId.isValid(nextSubjectId)) {
            return NextResponse.json(
                { error: 'Invalid course selection.', field: 'subject' },
                { status: 422 },
            );
        }
        if (nextChapterId && !mongoose.Types.ObjectId.isValid(nextChapterId)) {
            return NextResponse.json(
                { error: 'Invalid chapter selection.', field: 'chapter' },
                { status: 422 },
            );
        }

        const subjectExists = await Subject.exists({ _id: nextSubjectId });
        if (!subjectExists) {
            return NextResponse.json(
                { error: 'Selected course was not found.', field: 'subject' },
                { status: 422 },
            );
        }

        const subjectChanged = nextSubjectId !== oldSubjectId;
        if (nextChapterId) {
            const chapterMatches = await Chapter.exists({ _id: nextChapterId, subject: nextSubjectId });
            if (!chapterMatches) {
                return NextResponse.json(
                    { error: 'Selected chapter does not belong to this course.', field: 'chapter' },
                    { status: 422 },
                );
            }
        }

        const nextStatus = body.status !== undefined ? String(body.status) : String(note.status || 'draft');
        const wasLive = note.status === 'published' || note.status === 'scheduled';
        const isLiveTarget = nextStatus === 'published' || nextStatus === 'scheduled';
        const isPreExistingUnassigned = !oldChapterId && !nextChapterId && wasLive && !subjectChanged;

        if (isLiveTarget && !isPreExistingUnassigned) {
            const check = evaluateLessonPublishChecklist({
                title: body.title !== undefined ? String(body.title || '') : String(note.title || ''),
                slug: body.slug !== undefined ? String(body.slug || '') : String(note.slug || ''),
                subject: nextSubjectId,
                chapter: nextChapterId,
                content: body.content !== undefined ? String(body.content || '') : String(note.content || ''),
                contentJson:
                    body.contentJson !== undefined
                        ? ((body.contentJson as LessonJsonNode | null) || null)
                        : ((note.contentJson as LessonJsonNode | null) || null),
                resources:
                    body.resources !== undefined
                        ? ((body.resources as LessonResourceLike[] | null) || [])
                        : ((note.resources as LessonResourceLike[] | null) || []),
                status: nextStatus,
                scheduledPublishDate:
                    body.scheduledPublishDate !== undefined
                        ? (body.scheduledPublishDate as string | Date | null)
                        : note.scheduledPublishDate,
                isExistingUnassigned: isPreExistingUnassigned,
            });
            if (check.blockers.length > 0) {
                const first = check.blockers[0];
                return NextResponse.json(
                    {
                        error: `Cannot ${nextStatus === 'scheduled' ? 'schedule' : 'publish'} lesson: ${first.label} is required.`,
                        field: first.key,
                        blockers: check.blockers,
                    },
                    { status: 422 },
                );
            }
        }

        if (body.order !== undefined && body.order !== '') {
            const parsedOrder = Number(body.order);
            if (Number.isFinite(parsedOrder)) body.order = parsedOrder;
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
            const words = plainText.trim() ? plainText.trim().split(/\s+/).length : 0;
            body.readTime = words > 0 ? `${Math.ceil(words / 200)} min read` : '1 min read';
        }

        const setFields: Record<string, unknown> = { ...body, subject: nextSubjectId };
        const unsetFields: Record<string, 1> = {};
        if (chapterProvided) {
            if (nextChapterId) {
                setFields.chapter = nextChapterId;
            } else {
                delete setFields.chapter;
                unsetFields.chapter = 1;
            }
        }
        const updateDoc =
            Object.keys(unsetFields).length > 0
                ? { $set: setFields, $unset: unsetFields }
                : { $set: setFields };

        const finalNote = await Note.findByIdAndUpdate(id, updateDoc, { returnDocument: 'after' });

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

        const [oldSubj, newSubj] = await Promise.all([
            note.subject ? Subject.findById(note.subject).select('slug').lean() : null,
            finalNote?.subject && String(finalNote.subject) !== String(note.subject)
                ? Subject.findById(finalNote.subject).select('slug').lean()
                : null,
        ]);
        const oldSubjSlug = (oldSubj as { slug?: string } | null)?.slug;
        const newSubjSlug = (newSubj as { slug?: string } | null)?.slug ?? oldSubjSlug;

        revalidateCourseCaches({
            subjectSlugs: [oldSubjSlug, newSubjSlug],
            lessonPairs: [
                { subjectSlug: oldSubjSlug, noteSlug: note.slug },
                { subjectSlug: newSubjSlug, noteSlug: finalNote?.slug },
            ],
        });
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

        const deletedSubj = note.subject
            ? await Subject.findById(note.subject).select('slug').lean()
            : null;
        const deletedSubjSlug = (deletedSubj as { slug?: string } | null)?.slug;

        revalidateCourseCaches({
            subjectSlugs: [deletedSubjSlug],
            lessonPairs: [{ subjectSlug: deletedSubjSlug, noteSlug: note.slug }],
        });
        return NextResponse.json({ message: 'Note deleted' });
    } catch (error) {
        console.error('DELETE /api/writers-hub/notes/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to delete note' }, { status: 500 });
    }
}
