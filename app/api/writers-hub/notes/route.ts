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
        const query = searchParams.get('query') || '';
        const subject = searchParams.get('subject') || '';
        const skip = (page - 1) * limit;

        await dbConnect();

        const dbQuery: any = {};

        const isSuperOrAdmin = isAdmin(user);

        // Writers can only see their own notes
        if (!isSuperOrAdmin) {
            dbQuery.author = user.id;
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

        // Content and excerpt are not required for drafts
        if (!body.content) body.content = '';
        if (!body.excerpt) body.excerpt = '';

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

        const words = plainText.trim().split(/\s+/).length;
        const readTimeVal = words > 0 ? `${Math.ceil(words / 200)} min read` : '1 min read';

        await dbConnect();

        // Allow admins to assign authors
        const authorId = (isSuperOrAdmin && body.author) ? body.author : user.id;

        const note = await Note.create({ ...body, author: authorId, readTime: readTimeVal });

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
