import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Note from '@/models/Note';
import Subject from '@/models/Subject';
import Chapter from '@/models/Chapter';
import User from '@/models/User';
import Notification from '@/models/Notification';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidateCourseCaches } from '@/lib/cache-invalidation';
import { escapeRegex, pickAllowedFields } from '@/lib/security';
import { isAdmin, isStaff } from '@/lib/authz';
import { evaluateLessonPublishChecklist, type LessonJsonNode, type LessonResourceLike } from '@/lib/lesson-preview';

// GET - list notes (writers see only their own, admins see all)
export async function GET(request: Request) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session || !isStaff(user)) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
        const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
        const rawLimit = Number.parseInt(searchParams.get('limit') || '10', 10);
        const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 10;
        const view = searchParams.get('view') || '';
        const query = searchParams.get('query') || '';
        const subject = searchParams.get('subject') || '';
        const skip = (page - 1) * limit;

        await dbConnect();

        const dbQuery: Record<string, any> = {};
        const isSuperOrAdmin = isAdmin(user);

        // Writers can only see their own notes
        if (!isSuperOrAdmin) {
            dbQuery.author = user.id;
        }

        // Dedicated lightweight curriculum mode (no bodies, JSON, emails, or resource URLs)
        if (view === 'curriculum') {
            if (!subject || !mongoose.Types.ObjectId.isValid(subject)) {
                return NextResponse.json(
                    { error: 'A valid subject ID is required for view=curriculum.' },
                    { status: 400 },
                );
            }
            dbQuery.subject = subject;
            const [total, rows] = await Promise.all([
                Note.countDocuments(dbQuery),
                Note.find(dbQuery)
                    .select('_id title slug subject chapter order status scheduledPublishDate isFreePreview readTime author')
                    .sort({ chapter: 1, order: 1, _id: 1 })
                    .skip(skip)
                    .limit(limit)
                    .populate({ path: 'author', model: User, select: 'name' })
                    .lean(),
            ]);

            return NextResponse.json({
                notes: rows.map((n) => {
                    const row = n as Record<string, unknown>;
                    const authorObj = row.author as { _id?: unknown; name?: string } | null | undefined;
                    return {
                        _id: String(row._id),
                        title: String(row.title || ''),
                        slug: String(row.slug || ''),
                        subject: row.subject ? String(row.subject) : '',
                        chapter: row.chapter ? String(row.chapter) : null,
                        order: typeof row.order === 'number' && Number.isFinite(row.order) ? row.order : 0,
                        status: String(row.status || 'draft'),
                        scheduledPublishDate: row.scheduledPublishDate
                            ? new Date(row.scheduledPublishDate as string | Date).toISOString()
                            : null,
                        isFreePreview: Boolean(row.isFreePreview),
                        readTime: String(row.readTime || '1 min read'),
                        author: authorObj
                            ? {
                                  _id: authorObj._id ? String(authorObj._id) : undefined,
                                  name: String(authorObj.name || ''),
                              }
                            : null,
                    };
                }),
                total,
                totalPages: Math.max(1, Math.ceil(total / limit)),
                page,
                limit,
            });
        }

        if (query) {
            const searchRegex = new RegExp(escapeRegex(query.slice(0, 100)), 'i');
            dbQuery.$and = dbQuery.$and || [];
            dbQuery.$and.push({
                $or: [{ title: searchRegex }, { tags: searchRegex }],
            });
        }

        const sortParam = searchParams.get('sort') || 'newest';
        let sortQuery: any = { createdAt: -1 };
        if (sortParam === 'oldest') sortQuery = { createdAt: 1 };
        else if (sortParam === 'views_desc') sortQuery = { views: -1 };
        else if (sortParam === 'views_asc') sortQuery = { views: 1 };

        if (subject) {
            if (!/^[a-fA-F0-9]{24}$/.test(subject)) {
                return NextResponse.json({ notes: [], total: 0, totalPages: 0 });
            }
            dbQuery.subject = subject;
        }

        const total = await Note.countDocuments(dbQuery);
        const notes = await Note.find(dbQuery)
            .sort(sortQuery)
            .populate({ path: 'subject', model: Subject, select: 'name slug' })
            .populate({ path: 'chapter', model: Chapter, select: 'name slug order' })
            .populate({ path: 'author', model: User, select: 'name image email' })
            .skip(skip)
            .limit(limit)
            .lean();

        return NextResponse.json({
            notes: notes.map((n: any) => ({
                ...n,
                _id: n._id.toString(),
                createdAt: n.createdAt.toISOString(),
                subject: n.subject ? { _id: n.subject._id.toString(), name: n.subject.name, slug: n.subject.slug } : null,
                chapter: n.chapter ? { _id: n.chapter._id.toString(), name: n.chapter.name, slug: n.chapter.slug, order: n.chapter.order } : null,
                author: n.author ? { _id: n.author._id.toString(), name: n.author.name, image: n.author.image, email: n.author.email } : null,
            })),
            total,
            totalPages: Math.ceil(total / limit),
        });
    } catch (error) {
        console.error('GET /api/writers-hub/notes failed:', error);
        return NextResponse.json({ error: 'Failed to load notes' }, { status: 500 });
    }
}

// POST - create a new note
export async function POST(request: Request) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;

        if (!session || !isStaff(user)) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        const rawBody = await request.json();
        const isSuperOrAdmin = isAdmin(user);
        const allowedCreateFields = isSuperOrAdmin
            ? ([
                'title', 'slug', 'excerpt', 'content', 'contentJson',
                'subject', 'chapter', 'order', 'language', 'image',
                'tags', 'featured', 'status', 'scheduledPublishDate',
                'isFreePreview', 'isRestricted', 'resources', 'author',
                'seoTitle', 'seoDescription', 'canonicalUrl', 'ogImage', 'noindex',
            ] as const)
            : ([
                'title', 'slug', 'excerpt', 'content', 'contentJson',
                'subject', 'chapter', 'order', 'language', 'image',
                'tags', 'resources',
                'seoTitle', 'seoDescription', 'canonicalUrl', 'ogImage', 'noindex',
            ] as const);
        const body = pickAllowedFields<Record<string, any>>(rawBody, allowedCreateFields);

        if (!isSuperOrAdmin) {
            // Writers cannot bypass admin review or modify paywall/restriction flags
            const requestedStatus = String(rawBody?.status || 'draft');
            body.status = requestedStatus === 'pending_approval' ? 'pending_approval' : 'draft';
        }

        if (!body.title || !body.slug || !body.subject) {
            return NextResponse.json({ error: 'Title, Slug, and Subject are required.' }, { status: 400 });
        }

        const subjectId = String(body.subject).trim();
        if (!mongoose.Types.ObjectId.isValid(subjectId)) {
            return NextResponse.json(
                { error: 'Invalid course selection.', field: 'subject' },
                { status: 422 },
            );
        }

        // Normalize empty chapter selection to absent reference (never "" or invalid ObjectId)
        const rawChapter = body.chapter;
        const chapterId =
            rawChapter === null || rawChapter === undefined || String(rawChapter).trim() === ''
                ? ''
                : String(rawChapter).trim();
        if (chapterId && !mongoose.Types.ObjectId.isValid(chapterId)) {
            return NextResponse.json(
                { error: 'Invalid chapter selection.', field: 'chapter' },
                { status: 422 },
            );
        }

        // Content and excerpt are not required for drafts
        if (!body.content) body.content = '';
        if (!body.excerpt) body.excerpt = '';
        if (body.order !== undefined && body.order !== '') {
            const parsedOrder = Number(body.order);
            if (Number.isFinite(parsedOrder)) body.order = parsedOrder;
        }

        // Calculate read time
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
        const readTimeVal = words > 0 ? `${Math.ceil(words / 200)} min read` : '1 min read';

        await dbConnect();

        // Validate course exists and selected chapter belongs to that exact course
        const subjectExists = await Subject.exists({ _id: subjectId });
        if (!subjectExists) {
            return NextResponse.json(
                { error: 'Selected course was not found.', field: 'subject' },
                { status: 422 },
            );
        }

        if (chapterId) {
            const chapterMatches = await Chapter.exists({ _id: chapterId, subject: subjectId });
            if (!chapterMatches) {
                return NextResponse.json(
                    { error: 'Selected chapter does not belong to this course.', field: 'chapter' },
                    { status: 422 },
                );
            }
            body.chapter = chapterId;
        } else {
            delete body.chapter;
        }

        const targetStatus = String(body.status || 'draft');
        if (targetStatus === 'published' || targetStatus === 'scheduled') {
            const check = evaluateLessonPublishChecklist({
                title: String(body.title || ''),
                slug: String(body.slug || ''),
                subject: subjectId,
                chapter: chapterId,
                content: String(body.content || ''),
                contentJson: (body.contentJson as LessonJsonNode | null) || null,
                resources: (body.resources as LessonResourceLike[] | null) || [],
                status: targetStatus,
                scheduledPublishDate: body.scheduledPublishDate as string | Date | null,
            });
            if (check.blockers.length > 0) {
                const first = check.blockers[0];
                return NextResponse.json(
                    {
                        error: `Cannot ${targetStatus === 'scheduled' ? 'schedule' : 'publish'} lesson: ${first.label} is required.`,
                        field: first.key,
                        blockers: check.blockers,
                    },
                    { status: 422 },
                );
            }
        }

        // Allow admins to assign authors
        const authorId = (isSuperOrAdmin && body.author) ? body.author : user.id;

        const note = await Note.create({ ...body, subject: subjectId, author: authorId, readTime: readTimeVal });

        let createdSubjectSlug: string | undefined;
        if (body.subject) {
            const subjectDoc = await Subject.findById(body.subject).select('name slug').lean();
            createdSubjectSlug = (subjectDoc as { slug?: string } | null)?.slug;

            // Auto-broadcast if note is published immediately
            if (body.status === 'published') {
                try {
                    const subjectName = (subjectDoc as { name?: string } | null)?.name || 'a Course';
                    await Notification.create({
                        type: 'NEW_COURSE',
                        recipient: null, // Global
                        title: `New Note in ${subjectName}`,
                        message: note.title,
                        link: `/courses/${createdSubjectSlug || 'unknown'}/${note.slug}`
                    });
                } catch (notifError) {
                    console.error("Failed to auto-broadcast note notification:", notifError);
                }
            }
        }

        revalidateCourseCaches({
            subjectSlugs: [createdSubjectSlug],
            lessonPairs: [{ subjectSlug: createdSubjectSlug, noteSlug: note.slug }],
        });
        return NextResponse.json(note, { status: 201 });
    } catch (error: any) {
        if (error.code === 11000) {
            return NextResponse.json({ error: 'Slug must be unique.' }, { status: 409 });
        }
        console.error('POST /api/writers-hub/notes failed:', error);
        return NextResponse.json({ error: 'Failed to create note' }, { status: 500 });
    }
}
