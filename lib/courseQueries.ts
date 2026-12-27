import dbConnect from "@/lib/db";
import { buildPublishedSubjectFilter } from "@/lib/publication";
import Subject from "@/models/Subject";
import Chapter from "@/models/Chapter";
import Note from "@/models/Note";

export interface SubjectWithCounts {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  color?: string;
  level?: string;
  alignments?: string[];
  coverImage?: string;
  isRestricted?: boolean;
  status?: string;
  chapterCount: number;
  noteCount: number;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Fetches all published subjects along with chapter and published note counts
 * using two MongoDB aggregation pipelines instead of an N+1 loop.
 */
export async function getPublishedSubjectsWithCounts(): Promise<{
  subjects: SubjectWithCounts[];
  totalChapters: number;
  totalNotes: number;
}> {
  if (process.env.SKIP_DB_STATIC_PARAMS === "true") {
    return { subjects: [], totalChapters: 0, totalNotes: 0 };
  }

  await dbConnect();
  const now = new Date();

  const [subjects, chapterCounts, noteCounts] = await Promise.all([
    Subject.find(buildPublishedSubjectFilter()).sort({ createdAt: -1 }).lean(),
    Chapter.aggregate([
      { $group: { _id: "$subject", count: { $sum: 1 } } },
    ]),
    Note.aggregate([
      {
        $match: {
          $or: [
            { status: "published" },
            { status: "scheduled", scheduledPublishDate: { $lte: now } },
          ],
        },
      },
      { $group: { _id: "$subject", count: { $sum: 1 } } },
    ]),
  ]);

  const chapterMap = new Map<string, number>();
  for (const row of chapterCounts) {
    if (row._id) chapterMap.set(row._id.toString(), row.count);
  }

  const noteMap = new Map<string, number>();
  for (const row of noteCounts) {
    if (row._id) noteMap.set(row._id.toString(), row.count);
  }

  let totalChapters = 0;
  let totalNotes = 0;

  const formatted: SubjectWithCounts[] = subjects.map((subject) => {
    const raw = subject as Record<string, unknown> & { _id: { toString(): string } };
    const id = raw._id.toString();
    const chapterCount = chapterMap.get(id) || 0;
    const noteCount = noteMap.get(id) || 0;
    totalChapters += chapterCount;
    totalNotes += noteCount;

    return {
      ...(raw as unknown as Omit<SubjectWithCounts, "_id" | "chapterCount" | "noteCount">),
      _id: id,
      chapterCount,
      noteCount,
    };
  });

  return {
    subjects: JSON.parse(JSON.stringify(formatted)),
    totalChapters,
    totalNotes,
  };
}
