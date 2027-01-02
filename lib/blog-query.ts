export type BlogSortKey = "newest" | "oldest" | "popular";

export interface RawBlogSearchParams {
  q?: string | string[];
  lang?: string | string[];
  genre?: string | string[];
  category?: string | string[];
  sort?: string | string[];
  page?: string | string[];
  author?: string | string[];
}

export interface NormalizedBlogSearchParams {
  q: string;
  lang: string;
  genre: string;
  category: string;
  sort: BlogSortKey;
  page: number;
  author: string;
}

export interface CategorySummary {
  _id: string;
  name: string;
  language: string;
  genre: string;
  isActive: boolean;
}

function firstString(val: string | string[] | undefined): string {
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) {
    const found = val.find((v) => typeof v === "string" && v.trim().length > 0);
    return found ? found.trim() : "";
  }
  return "";
}

/**
 * Safely normalizes Next.js searchParams (handles repeated keys / arrays,
 * blanks, Unicode, invalid page numbers, and unsupported sort values).
 */
export function normalizeBlogSearchParams(
  raw: RawBlogSearchParams,
): NormalizedBlogSearchParams {
  const q = firstString(raw.q).slice(0, 100);
  const lang = firstString(raw.lang) || "All";
  const genre = firstString(raw.genre) || "All";
  const category = firstString(raw.category) || "All";
  const author = firstString(raw.author);

  const rawSort = firstString(raw.sort).toLowerCase();
  const sort: BlogSortKey =
    rawSort === "oldest" || rawSort === "popular" ? rawSort : "newest";

  const parsedPage = Number.parseInt(firstString(raw.page), 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.min(parsedPage, 10_000) : 1;

  return { q, lang, genre, category, sort, page, author };
}

/**
 * Computes the strict INTERSECTION of category, language, and genre filters.
 * Returns `null` when no category filter applies, or an array of matching ObjectId strings
 * (empty array means conflicting filters -> zero matching posts).
 */
export function resolveBlogCategoryFilterIds(
  categories: CategorySummary[],
  filters: Pick<NormalizedBlogSearchParams, "category" | "lang" | "genre">,
): string[] | null {
  const hasLang = Boolean(filters.lang && filters.lang !== "All");
  const hasGenre = Boolean(filters.genre && filters.genre !== "All");
  const hasCategory = Boolean(filters.category && filters.category !== "All");

  if (!hasLang && !hasGenre && !hasCategory) return null;

  let matched = categories;
  if (hasLang) {
    matched = matched.filter((c) => c.language === filters.lang);
  }
  if (hasGenre) {
    matched = matched.filter((c) => c.genre === filters.genre);
  }
  if (hasCategory) {
    matched = matched.filter((c) => c.name === filters.category);
  }
  return matched.map((c) => c._id);
}

/**
 * Returns deterministic sort spec with secondary `_id` tie-breaker
 * for equal dates or equal view counts.
 */
export function resolveBlogSortSpec(
  sort: BlogSortKey,
): Record<string, 1 | -1> {
  if (sort === "oldest") return { createdAt: 1, _id: 1 };
  if (sort === "popular") return { views: -1, createdAt: -1, _id: -1 };
  return { createdAt: -1, _id: -1 };
}
