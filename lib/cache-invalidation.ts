import { revalidatePath, revalidateTag } from "next/cache";

function cleanSlugs(slugs: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      slugs
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter(Boolean),
    ),
  );
}

/**
 * Targeted cache invalidation for blog post mutations (create, edit, publish,
 * unpublish, archive, delete, slug/restriction/category/schedule changes).
 * Uses `{ expire: 0 }` on the `blog-list` tag per Next.js 16 Route Handler docs
 * so stale visibility/deleted entries are never served after mutation.
 */
export function revalidateBlogCaches(options: {
  slugs?: Array<string | null | undefined>;
  includeHome?: boolean;
  includeFeedAndSitemap?: boolean;
}): void {
  const {
    slugs = [],
    includeHome = true,
    includeFeedAndSitemap = true,
  } = options;

  revalidateTag("blog-list", { expire: 0 });
  revalidatePath("/writers-hub/posts");
  revalidatePath("/blog");

  for (const slug of cleanSlugs(slugs)) {
    revalidatePath(`/blog/${slug}`);
  }

  if (includeHome) {
    revalidatePath("/");
  }
  if (includeFeedAndSitemap) {
    revalidatePath("/feed.xml");
    revalidatePath("/sitemap.xml");
  }
}

/**
 * Targeted cache invalidation for course/subject, chapter, and lesson/note mutations.
 * Revalidates both old and new parent course layouts and lesson URLs on renames/moves.
 */
export function revalidateCourseCaches(options: {
  subjectSlugs?: Array<string | null | undefined>;
  lessonPairs?: Array<{
    subjectSlug?: string | null;
    noteSlug?: string | null;
  }>;
  includeHome?: boolean;
  includeSitemap?: boolean;
}): void {
  const {
    subjectSlugs = [],
    lessonPairs = [],
    includeHome = true,
    includeSitemap = true,
  } = options;

  revalidatePath("/writers-hub/notes");
  revalidatePath("/courses");
  revalidatePath("/courses/all");

  for (const slug of cleanSlugs(subjectSlugs)) {
    revalidatePath(`/courses/${slug}`, "layout");
  }

  const seenLessons = new Set<string>();
  for (const pair of lessonPairs) {
    const s = typeof pair.subjectSlug === "string" ? pair.subjectSlug.trim() : "";
    const n = typeof pair.noteSlug === "string" ? pair.noteSlug.trim() : "";
    if (!s || !n) continue;
    const key = `${s}/${n}`;
    if (seenLessons.has(key)) continue;
    seenLessons.add(key);
    revalidatePath(`/courses/${s}/${n}`);
  }

  if (includeHome) {
    revalidatePath("/");
  }
  if (includeSitemap) {
    revalidatePath("/sitemap.xml");
  }
}

/**
 * Targeted cache invalidation for research collaboration mutations.
 * Revalidates both old and new detail URLs on rename/delete/unpublish.
 */
export function revalidateResearchCaches(options: {
  slugs?: Array<string | null | undefined>;
  includeHome?: boolean;
  includeSitemap?: boolean;
}): void {
  const {
    slugs = [],
    includeHome = true,
    includeSitemap = true,
  } = options;

  revalidatePath("/research");
  revalidatePath("/research/collaborations");

  for (const slug of cleanSlugs(slugs)) {
    revalidatePath(`/research/collaborations/${slug}`);
  }

  if (includeHome) {
    revalidatePath("/");
  }
  if (includeSitemap) {
    revalidatePath("/sitemap.xml");
  }
}
