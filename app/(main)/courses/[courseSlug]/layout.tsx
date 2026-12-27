import dbConnect from "@/lib/db";
import { buildPublishedSubjectFilter } from "@/lib/publication";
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

  // 2. Fetch Chapters for this subject
  const chapters = await Chapter.find({ subject: subject._id })
    .select("name slug subject order description")
    .sort({ order: 1 })
    .lean();

  // 3. Fetch only lightweight metadata for published Notes (never load full HTML/JSON bodies for sidebar)
  const now = new Date();
  const notes = await Note.find({
    subject: subject._id,
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  })
    .select("title slug order chapter isFreePreview")
    .sort({ order: 1 })
    .lean();

  // 4. Attach notes to their respective chapters
  const chaptersWithNotes = chapters.map((chap: any) => ({
    ...chap,
    _id: chap._id.toString(),
    subject: chap.subject.toString(),
    notes: notes
      .filter((n: any) => n.chapter?.toString() === chap._id.toString())
      .map((n: any) => ({
        ...n,
        _id: n._id.toString(),
        chapter: n.chapter?.toString() || null,
      })),
  }));

  return JSON.parse(
    JSON.stringify({
      subject: { ...subject, _id: subject._id.toString() },
      chapters: chaptersWithNotes,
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
