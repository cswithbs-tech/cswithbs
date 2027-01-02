import Link from "next/link";
import {
  ChevronRight,
  FileText,
  BookOpen,
  ChevronDown,
  Clock,
  Layers,
  GraduationCap,
  Tag,
  Lock,
  Link as LinkIcon,
  Download
} from "lucide-react";
import dbConnect from "@/lib/db";
import { buildPublishedSubjectFilter } from "@/lib/publication";
import { buildCourseOutline, type OutlineChapterInput, type OutlineNoteInput } from "@/lib/course-outline";
import Subject from "@/models/Subject";
import Chapter from "@/models/Chapter";
import Note from "@/models/Note";
import { notFound } from "next/navigation";
import { Container } from "@/app/components/ui/Container";
import { CourseCurriculumClient } from "./CourseCurriculumClient";
import { getSubjectBadgeStyle } from "@/lib/theme-colors";

export const revalidate = 3600;
export const dynamicParams = true; // Allow new courses to be accessed dynamically

import type { Metadata } from "next";

export async function generateStaticParams() {
  if (process.env.SKIP_DB_STATIC_PARAMS === "true") return [];
  try {
    await dbConnect();
    const subjects = await Subject.find(buildPublishedSubjectFilter()).select("slug").lean();
    return subjects.map((subject: any) => ({
      courseSlug: subject.slug,
    }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ courseSlug: string }>;
}): Promise<Metadata> {
  const { courseSlug } = await params;
  await dbConnect();
  const subject = await Subject.findOne({ slug: courseSlug, ...buildPublishedSubjectFilter() }).lean();

  if (!subject) {
    return {
      title: "Course Not Found",
      description: "The requested course could not be found.",
    };
  }

  const title = `${subject.name} Course`;
  const description = subject.description || `Master ${subject.name} with structured chapters and comprehensive notes.`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      images: subject.coverImage ? [subject.coverImage] : [],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: subject.coverImage ? [subject.coverImage] : [],
    },
  };
}

async function getCourseData(courseSlug: string) {
  await dbConnect();

  const subject = await Subject.findOne({ slug: courseSlug, ...buildPublishedSubjectFilter() }).lean();
  if (!subject) return null;

  const chapters = await Chapter.find({ subject: subject._id })
    .sort({ order: 1 })
    .lean();

  const now = new Date();
  const notes = await Note.find({
    subject: subject._id,
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  })
    .select("title slug excerpt order subject chapter readTime isFreePreview")
    .sort({ order: 1, _id: 1 })
    .lean();

  const normalizedChapters: OutlineChapterInput[] = chapters.map((chap) => ({
    _id: chap._id.toString(),
    name: String(chap.name || ""),
    slug: chap.slug ? String(chap.slug) : undefined,
    subject: chap.subject.toString(),
    order: typeof chap.order === "number" ? chap.order : null,
    description: typeof chap.description === "string" ? chap.description : "",
    // Never serialize raw URLs for premium resources into public HTML/RSC payload.
    resources: Array.isArray(chap.resources)
      ? chap.resources.map((r: { isPremium?: boolean; url?: string; title?: string; type?: string; _id?: unknown }) =>
          r?.isPremium
            ? { ...r, _id: r._id ? String(r._id) : undefined, title: String(r.title || ""), url: "" }
            : { ...r, _id: r._id ? String(r._id) : undefined, title: String(r.title || "") },
        )
      : [],
  }));

  const normalizedNotes: OutlineNoteInput[] = notes.map((n) => ({
    _id: n._id.toString(),
    title: String(n.title || ""),
    slug: String(n.slug || ""),
    excerpt: typeof n.excerpt === "string" ? n.excerpt : "",
    order: typeof n.order === "number" ? n.order : null,
    subject: n.subject?.toString() || subject._id.toString(),
    chapter: n.chapter?.toString() || null,
    readTime: typeof n.readTime === "string" ? n.readTime : undefined,
    isFreePreview: Boolean(n.isFreePreview),
  }));

  const outline = buildCourseOutline({
    chapters: normalizedChapters,
    notes: normalizedNotes,
    unassignedLabel: "Other lessons",
  });

  return JSON.parse(
    JSON.stringify({
      subject: { ...subject, _id: subject._id.toString() },
      chapters: outline.groups,
      totalNotes: outline.totalNotes,
    }),
  );
}

export default async function CourseIndexPage({
  params,
}: {
  params: Promise<{ courseSlug: string }>;
}) {
  const { courseSlug } = await params;
  const courseData = await getCourseData(courseSlug);

  if (!courseData) notFound();

  const { subject, chapters, totalNotes } = courseData;
  const accentColor = subject.color || "#E2C6B9";

  // First note for "Start Learning" button
  const firstNote = chapters.find((c: any) => c.notes?.length > 0)?.notes?.[0];

  return (
    <div className="py-10 md:py-14">
      <Container className="max-w-5xl mx-auto">
        {/* Subject Header Banner */}
        <div className="relative bg-[#0d0d0d] light:bg-card border border-white/10 light:border-border rounded-3xl overflow-hidden mb-14 shadow-2xl shadow-black/50 light:shadow-lg">
          {/* Dark Mode watermark + gradient fade */}
          <div className="absolute inset-0 bg-gradient-to-r from-[#0d0d0d] via-[#0d0d0d]/90 to-transparent z-10 light:hidden" />
          {subject.coverImage && (
            <img
              src={subject.coverImage}
              alt={subject.name}
              className="absolute inset-0 w-full h-full object-cover opacity-20 light:hidden"
            />
          )}

          {/* Cream Light Mode: right-weighted cover image with directional alpha fade */}
          {subject.coverImage && (
            <img
              src={subject.coverImage}
              alt={subject.name}
              className="hidden light:block absolute inset-y-0 right-0 w-full md:w-[58%] lg:w-[52%] h-full object-cover object-right opacity-85 pointer-events-none select-none"
              style={{
                WebkitMaskImage:
                  "linear-gradient(to left, rgba(0,0,0,0.92) 22%, rgba(0,0,0,0.42) 55%, transparent 94%)",
                maskImage:
                  "linear-gradient(to left, rgba(0,0,0,0.92) 22%, rgba(0,0,0,0.42) 55%, transparent 94%)",
              }}
            />
          )}
          
          <div className="relative z-20 p-8 md:p-12 lg:p-16 flex flex-col gap-6 justify-between items-start">
            <div className="max-w-xl w-full">
              {/* Title */}
              <h1 className="text-4xl md:text-5xl lg:text-6xl font-black text-transparent bg-clip-text bg-gradient-to-b from-white to-white/60 light:bg-none light:text-foreground leading-tight tracking-tighter mb-4 font-display">
                {subject.name}
              </h1>
              
              {/* Description */}
              <p className="text-zinc-400 light:text-muted leading-relaxed mb-8 text-base md:text-lg max-w-lg font-medium">
                {subject.description ||
                  `Explore ${chapters.length} chapters and ${totalNotes} notes in this comprehensive course.`}
              </p>

              {/* Bottom Meta: Stats, Level, Tags */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5 px-3 py-1.5 bg-white/[0.03] light:bg-surface-elevated border border-white/10 light:border-border rounded-lg text-xs font-mono">
                  <Layers className="w-3.5 h-3.5 text-accent" />
                  <span className="text-white light:text-foreground font-bold">{chapters.length}</span>
                  <span className="text-zinc-500 light:text-muted">Chapters</span>
                </div>
                <div className="flex items-center gap-1.5 px-3 py-1.5 bg-white/[0.03] light:bg-surface-elevated border border-white/10 light:border-border rounded-lg text-xs font-mono">
                  <FileText className="w-3.5 h-3.5 text-accent" />
                  <span className="text-white light:text-foreground font-bold">{totalNotes}</span>
                  <span className="text-zinc-500 light:text-muted">Notes</span>
                </div>
                
                {subject.level && subject.level !== "All Levels" && (
                  <span
                    className="accent-badge px-3 py-1.5 rounded-lg text-[10px] font-bold border uppercase tracking-widest"
                    style={getSubjectBadgeStyle(accentColor)}
                  >
                    {subject.level}
                  </span>
                )}
                
                {subject.alignments?.map((tag: string, i: number) => (
                  <span
                    key={i}
                    className="px-3 py-1.5 rounded-lg text-[10px] font-bold bg-white/[0.03] light:bg-surface-elevated text-zinc-300 light:text-foreground border border-white/10 light:border-border uppercase tracking-widest flex items-center gap-1.5"
                  >
                    <Tag className="w-3 h-3 text-zinc-500 light:text-muted" />
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        <CourseCurriculumClient
          courseSlug={courseSlug}
          subject={subject}
          chapters={chapters}
          accentColor={accentColor}
          firstNote={firstNote}
        />
      </Container>
    </div>
  );
}
