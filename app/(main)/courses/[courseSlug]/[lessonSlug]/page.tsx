import type { Metadata } from "next";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Tag,
  BookOpen,
} from "lucide-react";
import dbConnect from "@/lib/db";
import { buildPublishedSubjectFilter } from "@/lib/publication";
import { buildCourseOutline, resolveLessonNavigation, type OutlineChapterInput, type OutlineNoteInput } from "@/lib/course-outline";
import { buildLessonGuestTeaser, resolveLessonCanonicalUrl, type LessonJsonNode } from "@/lib/lesson-preview";
import Subject from "@/models/Subject";
import Chapter from "@/models/Chapter";
import Note from "@/models/Note";
import { notFound } from "next/navigation";
import { Container } from "@/app/components/ui/Container";
import { LessonClientWrapper } from "./LessonClientWrapper";
import { getSubjectBadgeStyle } from "@/lib/theme-colors";

export const revalidate = 3600;
export const dynamicParams = true;

interface LeanSubjectRef {
  _id: { toString(): string };
  slug: string;
}

interface LeanNoteRef {
  slug: string;
  subject?: { toString(): string };
}

interface LeanResourceItem {
  _id?: { toString(): string } | string;
  title: string;
  type?: string;
  isPremium?: boolean;
}

export async function generateStaticParams() {
  if (process.env.SKIP_DB_STATIC_PARAMS === "true") return [];
  try {
    await dbConnect();
    const now = new Date();
    const activeSubjects = (await Subject.find(buildPublishedSubjectFilter())
      .select("_id slug")
      .lean()) as unknown as LeanSubjectRef[];

    const subjectSlugMap = new Map<string, string>();
    for (const s of activeSubjects) {
      subjectSlugMap.set(s._id.toString(), s.slug);
    }

    const notes = (await Note.find({
      subject: { $in: Array.from(subjectSlugMap.keys()) },
      $or: [
        { status: "published" },
        { status: "scheduled", scheduledPublishDate: { $lte: now } },
      ],
    })
      .select("slug subject")
      .lean()) as unknown as LeanNoteRef[];

    return notes
      .filter((n) => n.subject && subjectSlugMap.has(n.subject.toString()))
      .map((n) => ({
        courseSlug: subjectSlugMap.get(n.subject!.toString())!,
        lessonSlug: n.slug,
      }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ courseSlug: string; lessonSlug: string }>;
}): Promise<Metadata> {
  const { courseSlug, lessonSlug } = await params;

  await dbConnect();
  const subject = await Subject.findOne({
    slug: courseSlug,
    ...buildPublishedSubjectFilter(),
  })
    .select("name")
    .lean();
  if (!subject) return { title: "Lesson Not Found" };

  const now = new Date();
  const currentNote = await Note.findOne({
    subject: subject._id,
    slug: lessonSlug,
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  })
    .select("title excerpt seoTitle seoDescription canonicalUrl ogImage noindex image")
    .lean();

  if (!currentNote) return { title: "Lesson Not Found" };

  const noteMeta = currentNote as {
    title?: string;
    excerpt?: string;
    seoTitle?: string;
    seoDescription?: string;
    canonicalUrl?: string;
    ogImage?: string;
    noindex?: boolean;
    image?: string;
  };
  const title = noteMeta.seoTitle?.trim() || `${noteMeta.title} | ${subject.name}`;
  const description =
    noteMeta.seoDescription?.trim() ||
    noteMeta.excerpt ||
    `Study ${noteMeta.title} in the ${subject.name} course on CSWITHBS.`;
  const canonical = resolveLessonCanonicalUrl({
    canonicalUrl: noteMeta.canonicalUrl,
    courseSlug,
    lessonSlug,
  });
  const ogImg = noteMeta.ogImage?.trim() || noteMeta.image?.trim() || undefined;

  return {
    title,
    description,
    alternates: { canonical },
    ...(noteMeta.noindex ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      title,
      description,
      type: "article",
      url: canonical,
      ...(ogImg ? { images: [ogImg] } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      ...(ogImg ? { images: [ogImg] } : {}),
    },
  };
}

async function getNoteData(subjectSlug: string, noteSlug: string) {
  await dbConnect();

  const subject = await Subject.findOne({
    slug: subjectSlug,
    ...buildPublishedSubjectFilter(),
  }).lean();
  if (!subject) return null;

  const now = new Date();
  const currentNote = await Note.findOne({
    subject: subject._id,
    slug: noteSlug,
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  })
    .populate("chapter")
    .lean();

  if (!currentNote) return null;

  const [chaptersRaw, allNotesRaw] = await Promise.all([
    Chapter.find({ subject: subject._id })
      .select("_id name slug order")
      .sort({ order: 1, _id: 1 })
      .lean(),
    Note.find({
      subject: subject._id,
      $or: [
        { status: "published" },
        { status: "scheduled", scheduledPublishDate: { $lte: now } },
      ],
    })
      .select("title slug order chapter")
      .sort({ order: 1, _id: 1 })
      .lean(),
  ]);

  const outline = buildCourseOutline({
    chapters: (chaptersRaw as Array<Record<string, unknown>>).map<OutlineChapterInput>((c) => ({
      _id: String(c._id),
      name: String(c.name || ""),
      slug: c.slug ? String(c.slug) : undefined,
      order: typeof c.order === "number" ? c.order : null,
    })),
    notes: (allNotesRaw as Array<Record<string, unknown>>).map<OutlineNoteInput>((n) => ({
      _id: String(n._id),
      title: String(n.title || ""),
      slug: String(n.slug || ""),
      order: typeof n.order === "number" ? n.order : null,
      chapter: n.chapter ? String(n.chapter) : null,
    })),
    unassignedLabel: "Other lessons",
  });

  const { prevNote, nextNote } = resolveLessonNavigation(outline.flatNotes, noteSlug);

  return JSON.parse(
    JSON.stringify({
      subject,
      currentNote,
      prevNote,
      nextNote,
    })
  );
}

export default async function LessonPage({
  params,
}: {
  params: Promise<{ courseSlug: string; lessonSlug: string }>;
}) {
  const { courseSlug, lessonSlug } = await params;
  const data = await getNoteData(courseSlug, lessonSlug);

  if (!data) notFound();

  const { subject, currentNote, prevNote, nextNote } = data;
  const accentColor = subject.color || "#E2C6B9";

  if (subject) {
    if (!currentNote.level && subject.level) {
      currentNote.level = subject.level;
    }
    if (subject.isRestricted === true) {
      currentNote.isRestricted = true;
    }
  }

  const isFree = Boolean(currentNote.isFreePreview);
  const previewContentJson = buildLessonGuestTeaser(
    currentNote.contentJson as LessonJsonNode | null | undefined,
    currentNote.excerpt,
  );

  const rawResources = (currentNote.resources || []) as LeanResourceItem[];
  const publicResources = rawResources.map((r) => ({
    _id: r._id ? String(r._id) : undefined,
    title: r.title,
    type: r.type,
    isPremium: Boolean(r.isPremium),
    url: "",
  }));

  const noteMeta = {
    _id: currentNote._id,
    title: currentNote.title,
    excerpt: currentNote.excerpt,
    readTime: currentNote.readTime || undefined,
    isFreePreview: isFree,
    isRestricted: currentNote.isRestricted,
    level: currentNote.level,
    tags: currentNote.tags,
  };

  return (
    <div className="min-h-screen pt-4 pb-32 md:pt-6 md:pb-48">
      <Container className="max-w-4xl mx-auto">
        <div className="flex flex-wrap items-center gap-3 mb-6">
          {currentNote.chapter && (
            <span
              className="accent-badge px-3 py-1 rounded-full text-xs font-bold border"
              style={getSubjectBadgeStyle(accentColor)}
            >
              {currentNote.chapter.name}
            </span>
          )}
          <span className="flex items-center gap-1.5 text-xs font-mono text-zinc-600 light:text-muted">
            <Clock className="w-3.5 h-3.5" />
            Last Updated:{" "}
            {new Date(currentNote.updatedAt).toLocaleDateString(undefined, {
              year: "numeric",
              month: "short",
              day: "numeric",
            })}
          </span>
          {currentNote.tags && currentNote.tags.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap">
              {currentNote.tags.slice(0, 4).map((tag: string, i: number) => (
                <span
                  key={i}
                  className="flex items-center gap-1 px-2.5 py-0.5 bg-white/5 light:bg-card border border-white/10 light:border-border text-zinc-400 light:text-muted text-xs rounded-full"
                >
                  <Tag className="w-2.5 h-2.5" />
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        <h1 className="text-4xl md:text-5xl font-black text-white light:text-foreground leading-[1.15] md:leading-tight font-display tracking-wide mb-8">
          {currentNote.title}
        </h1>

        {currentNote.image && (
          <div className="w-full rounded-2xl overflow-hidden border border-white/10 light:border-border mb-10">
            <img
              src={currentNote.image}
              alt={currentNote.title}
              className="w-full object-cover"
            />
          </div>
        )}

        <LessonClientWrapper
          noteMeta={noteMeta}
          previewContentJson={previewContentJson}
          freeContent={isFree ? currentNote.content || "" : ""}
          freeContentJson={isFree ? currentNote.contentJson || null : null}
          publicResources={publicResources}
          accentColor={accentColor}
        />

        <div className="mt-20 pt-12 border-t border-white/10 light:border-border">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {prevNote ? (
              <Link
                href={`/courses/${courseSlug}/${prevNote.slug}`}
                className="flex flex-col gap-1.5 p-5 border border-white/10 light:border-border light:bg-card rounded-2xl hover:bg-white/[0.03] light:hover:bg-surface-elevated hover:border-white/20 light:hover:border-accent/40 transition-all group text-left"
              >
                <span className="flex items-center gap-1.5 text-xs text-zinc-600 light:text-muted font-medium uppercase tracking-wider group-hover:text-zinc-400 light:group-hover:text-foreground transition-colors">
                  <ChevronLeft className="w-4 h-4" />
                  Previous
                </span>
                <span className="text-sm font-bold text-white light:text-foreground line-clamp-2 leading-snug group-hover:text-accent transition-colors">
                  {prevNote.title}
                </span>
              </Link>
            ) : (
              <div />
            )}

            {nextNote ? (
              <Link
                href={`/courses/${courseSlug}/${nextNote.slug}`}
                className="flex flex-col gap-1.5 p-5 border border-white/10 light:border-border light:bg-card rounded-2xl hover:bg-white/[0.03] light:hover:bg-surface-elevated hover:border-white/20 light:hover:border-accent/40 transition-all group text-right"
              >
                <span className="flex items-center justify-end gap-1.5 text-xs text-zinc-600 light:text-muted font-medium uppercase tracking-wider group-hover:text-zinc-400 light:group-hover:text-foreground transition-colors">
                  Next
                  <ChevronRight className="w-4 h-4" />
                </span>
                <span className="text-sm font-bold text-white light:text-foreground line-clamp-2 leading-snug group-hover:text-accent transition-colors">
                  {nextNote.title}
                </span>
              </Link>
            ) : (
              <div className="flex flex-col gap-1.5 p-5 border border-white/5 light:border-border light:bg-card rounded-2xl text-right opacity-50">
                <span className="flex items-center justify-end gap-1.5 text-xs text-zinc-600 light:text-muted font-medium uppercase tracking-wider">
                  You&apos;re done!
                  <BookOpen className="w-4 h-4" />
                </span>
                <span className="text-sm text-zinc-600 light:text-muted">End of course</span>
              </div>
            )}
          </div>
        </div>
      </Container>
    </div>
  );
}
