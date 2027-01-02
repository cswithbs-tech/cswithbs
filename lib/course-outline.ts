export const UNASSIGNED_GROUP_ID = "__unassigned__";

export interface OutlineChapterInput {
  _id: string;
  name: string;
  slug?: string;
  subject?: string;
  order?: number | null;
  description?: string;
  resources?: Array<{
    _id?: string;
    title: string;
    type?: string;
    url?: string;
    isPremium?: boolean;
  }>;
}

export interface OutlineNoteInput {
  _id: string;
  title: string;
  slug: string;
  subject?: string;
  chapter?: string | { _id?: string; id?: string; order?: number | null; name?: string } | null;
  order?: number | null;
  status?: string;
  scheduledPublishDate?: string | Date | null;
  isFreePreview?: boolean;
  readTime?: string;
  excerpt?: string;
  author?: { _id?: string; name?: string } | string | null;
}

export interface OutlineGroup<
  C extends OutlineChapterInput = OutlineChapterInput,
  N extends OutlineNoteInput = OutlineNoteInput,
> {
  _id: string;
  isVirtualUnassigned: boolean;
  name: string;
  slug?: string;
  order: number | null;
  description?: string;
  resources?: C["resources"];
  notes: N[];
}

function numericOrder(val: unknown): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.POSITIVE_INFINITY;
}

function compareByOrderThenId(
  a: { _id: string; order?: number | null },
  b: { _id: string; order?: number | null },
): number {
  const oa = numericOrder(a.order);
  const ob = numericOrder(b.order);
  if (oa !== ob) return oa - ob;
  return String(a._id).localeCompare(String(b._id));
}

function extractChapterId(chapter: OutlineNoteInput["chapter"]): string {
  if (!chapter) return "";
  if (typeof chapter === "string") return chapter.trim();
  return String(chapter._id || chapter.id || "").trim();
}

/**
 * Pure, DB-free course outline builder shared across Writers Hub curriculum,
 * public course index, course sidebar layout, and lesson prev/next navigation.
 *
 * - Groups notes by chapter ID via Map
 * - Sorts chapters by numeric order (preserving 0!) then stable ID
 * - Sorts notes inside each chapter by numeric order (preserving 0!) then stable ID
 * - Places notes without a valid matching chapter into a final virtual group
 *   (never fabricating a chapter record in MongoDB)
 * - Flattens grouped output so tied chapter orders can never interleave in Prev/Next
 */
export function buildCourseOutline<
  C extends OutlineChapterInput,
  N extends OutlineNoteInput,
>(params: {
  chapters: C[];
  notes: N[];
  unassignedLabel?: string;
  includeEmptyUnassigned?: boolean;
}): {
  groups: OutlineGroup<C, N>[];
  flatNotes: N[];
  totalNotes: number;
  unassignedNotes: N[];
} {
  const {
    chapters,
    notes,
    unassignedLabel = "Other lessons",
    includeEmptyUnassigned = false,
  } = params;

  const sortedChapters = [...chapters].sort(compareByOrderThenId);
  const validChapterIds = new Set(sortedChapters.map((c) => String(c._id)));
  const notesByChapter = new Map<string, N[]>();
  const unassignedNotes: N[] = [];

  for (const note of notes) {
    const chId = extractChapterId(note.chapter);
    if (chId && validChapterIds.has(chId)) {
      const bucket = notesByChapter.get(chId);
      if (bucket) bucket.push(note);
      else notesByChapter.set(chId, [note]);
    } else {
      unassignedNotes.push(note);
    }
  }

  const groups: OutlineGroup<C, N>[] = sortedChapters.map((chap) => {
    const bucket = notesByChapter.get(String(chap._id)) || [];
    bucket.sort(compareByOrderThenId);
    return {
      _id: String(chap._id),
      isVirtualUnassigned: false,
      name: chap.name,
      slug: chap.slug,
      order: typeof chap.order === "number" && Number.isFinite(chap.order) ? chap.order : null,
      description: chap.description,
      resources: chap.resources,
      notes: bucket,
    };
  });

  unassignedNotes.sort(compareByOrderThenId);
  if (unassignedNotes.length > 0 || includeEmptyUnassigned) {
    groups.push({
      _id: UNASSIGNED_GROUP_ID,
      isVirtualUnassigned: true,
      name: unassignedLabel,
      order: null,
      description: "",
      resources: [],
      notes: unassignedNotes,
    });
  }

  const flatNotes: N[] = [];
  for (const group of groups) {
    for (const note of group.notes) {
      flatNotes.push(note);
    }
  }

  return {
    groups,
    flatNotes,
    totalNotes: flatNotes.length,
    unassignedNotes,
  };
}

/**
 * Resolves active lesson and Previous/Next links using EXACT slug equality.
 */
export function resolveLessonNavigation<N extends { slug: string }>(
  flatNotes: N[],
  activeLessonSlug: string,
): {
  activeIndex: number;
  activeNote: N | null;
  prevNote: N | null;
  nextNote: N | null;
} {
  const activeIndex = flatNotes.findIndex((n) => n.slug === activeLessonSlug);
  if (activeIndex < 0) {
    return { activeIndex: -1, activeNote: null, prevNote: null, nextNote: null };
  }
  return {
    activeIndex,
    activeNote: flatNotes[activeIndex],
    prevNote: activeIndex > 0 ? flatNotes[activeIndex - 1] : null,
    nextNote: activeIndex < flatNotes.length - 1 ? flatNotes[activeIndex + 1] : null,
  };
}

/**
 * Returns the set of numeric order values that appear more than once in `items`.
 */
export function findDuplicateOrders(
  items: Array<{ order?: number | null }>,
): Set<number> {
  const counts = new Map<number, number>();
  for (const item of items) {
    if (typeof item.order !== "number" || !Number.isFinite(item.order)) continue;
    counts.set(item.order, (counts.get(item.order) || 0) + 1);
  }
  const dupes = new Set<number>();
  for (const [order, count] of counts.entries()) {
    if (count > 1) dupes.add(order);
  }
  return dupes;
}
