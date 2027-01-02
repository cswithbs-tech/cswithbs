import dbConnect from "@/lib/db";
import { buildPublishedSubjectFilter } from "@/lib/publication";
import { buildCourseOutline, type OutlineChapterInput, type OutlineNoteInput } from "@/lib/course-outline";
import Subject from "@/models/Subject";
import Chapter from "@/models/Chapter";
import Note from "@/models/Note";
import { SidebarClient } from "./SidebarClient";
import { notFound } from "next/navigation";

export const revalidate = 3600; // Edge-cache course sidebar for 1 hour (revalidated on edits)

async function getCourseData(courseSlug: string) {
  if (process.env.SKIP_DB_STATIC_PARAMS === "true") return null;

  await dbConnect();

  // 1. Fetch published Subject only (matches page.tsx strict published filter)
  const subject = await Subject.findOne({ slug: courseSlug, ...buildPublishedSubjectFilter() }).lean();
  if (!subject) return null;

  // 2. Fetch Chapters & lightweight published Note metadata in parallel
  const now = new Date();
  const [chaptersRaw, notesRaw] = await Promise.all([
    Chapter.find({ subject: subject._id })
      .select("name slug subject order description")
      .sort({ order: 1, _id: 1 })
      .lean(),
    Note.find({
      subject: subject._id,
      $or: [
        { status: "published" },
        { status: "scheduled", scheduledPublishDate: { $lte: now } },
      ],
    })
      .select("title slug order chapter isFreePreview")
      .sort({ order: 1, _id: 1 })
      .lean(),
  ]);

  const chapters: OutlineChapterInput[] = (chaptersRaw as Array<Record<string, unknown>>).map((c) => ({
    _id: String(c._id),
    name: String(c.name || ""),
    slug: c.slug ? String(c.slug) : undefined,
    subject: c.subject ? String(c.subject) : String(subject._id),
    order: typeof c.order === "number" ? c.order : null,
    description: typeof c.description === "string" ? c.description : "",
  }));

  const notes: OutlineNoteInput[] = (notesRaw as Array<Record<string, unknown>>).map((n) => ({
    _id: String(n._id),
    title: String(n.title || ""),
    slug: String(n.slug || ""),
    order: typeof n.order === "number" ? n.order : null,
    chapter: n.chapter ? String(n.chapter) : null,
    isFreePreview: Boolean(n.isFreePreview),
  }));

  const outline = buildCourseOutline({
    chapters,
    notes,
    unassignedLabel: "Other lessons",
  });

  return JSON.parse(
    JSON.stringify({
      subject: { ...subject, _id: subject._id.toString() },
      chapters: outline.groups,
    })
  );
}

export default async function CourseLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ courseSlug: string }>;
}) {
  const { courseSlug } = await params;
  const courseData = await getCourseData(courseSlug);

  if (!courseData) {
    notFound();
  }

  return (
    <div className="min-h-screen bg-black light:bg-background pt-20 flex flex-col md:flex-row transition-colors">
      <SidebarClient
        courseSlug={courseSlug}
        subject={courseData.subject}
        chapters={courseData.chapters}
      />

      {/* Main Content Area */}
      <main className="flex-1 bg-black light:bg-background overflow-x-hidden min-h-screen transition-colors">
        {children}
      </main>
    </div>
  );
}
