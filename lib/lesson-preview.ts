export interface LessonJsonNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: LessonJsonNode[];
  text?: string;
  [key: string]: unknown;
}

export interface LessonResourceLike {
  title?: string;
  type?: string;
  url?: string;
  isPremium?: boolean;
}

/**
 * Pure helper extracting the guest teaser preview (first 3 TipTap content nodes
 * or excerpt fallback). Shared between LessonPage and in-editor Preview modal.
 */
export function buildLessonGuestTeaser(
  contentJson: LessonJsonNode | null | undefined,
  excerpt?: string | null,
): LessonJsonNode {
  if (contentJson && Array.isArray(contentJson.content) && contentJson.content.length > 0) {
    return {
      ...contentJson,
      type: contentJson.type || "doc",
      content: contentJson.content.slice(0, 3),
    };
  }
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: excerpt?.trim() || "Unlock the full lesson to read more.",
          },
        ],
      },
    ],
  };
}

const RICH_CONTENT_NODE_TYPES = new Set([
  "image",
  "youtube",
  "codeBlock",
  "mathEquation",
  "mermaid",
  "table",
]);

function jsonNodeHasContent(node: LessonJsonNode | null | undefined): boolean {
  if (!node) return false;
  if (node.type && RICH_CONTENT_NODE_TYPES.has(node.type)) return true;
  if (typeof node.text === "string" && node.text.trim().length > 0) return true;
  if (Array.isArray(node.content)) {
    return node.content.some((child) => jsonNodeHasContent(child));
  }
  return false;
}

function jsonCountHeadings(node: LessonJsonNode | null | undefined): number {
  if (!node) return 0;
  let count = 0;
  if (node.type === "heading") {
    const level = Number(node.attrs?.level || 0);
    if (level === 2 || level === 3) count += 1;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      count += jsonCountHeadings(child);
    }
  }
  return count;
}

/**
 * Recognizes text, image, video/youtube, code, equation, diagram, table, or
 * resource-only lessons as having meaningful content.
 */
export function hasMeaningfulLessonContent(params: {
  content?: string | null;
  contentJson?: LessonJsonNode | null;
  resources?: LessonResourceLike[] | null;
}): boolean {
  if (jsonNodeHasContent(params.contentJson)) return true;
  const html = typeof params.content === "string" ? params.content : "";
  if (html) {
    if (/<(img|iframe|pre|table|div[^>]+data-type="mermaid"|span[^>]+data-type="math-equation")/i.test(html)) {
      return true;
    }
    const text = html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").trim();
    if (text.length > 0) return true;
  }
  if (
    Array.isArray(params.resources) &&
    params.resources.some((r) => Boolean(r?.title?.trim()) && Boolean(r?.url?.trim()))
  ) {
    return true;
  }
  return false;
}

export interface LessonChecklistItem {
  key: string;
  label: string;
  level: "blocker" | "warning";
  ok: boolean;
  detail?: string;
}

export function evaluateLessonPublishChecklist(params: {
  title?: string | null;
  slug?: string | null;
  subject?: string | null;
  chapter?: string | null;
  content?: string | null;
  contentJson?: LessonJsonNode | null;
  resources?: LessonResourceLike[] | null;
  status?: string | null;
  scheduledPublishDate?: string | Date | null;
  order?: number | null;
  siblingOrders?: number[];
  canonicalUrl?: string | null;
  isExistingUnassigned?: boolean;
}): {
  items: LessonChecklistItem[];
  blockers: LessonChecklistItem[];
  warnings: LessonChecklistItem[];
} {
  const titleOk = Boolean(params.title && params.title.trim().length > 0);
  const slugOk = Boolean(params.slug && params.slug.trim().length > 0);
  const subjectOk = Boolean(params.subject && params.subject.trim().length > 0);
  const chapterOk = Boolean(params.chapter && params.chapter.trim().length > 0) || Boolean(params.isExistingUnassigned);
  const contentOk = hasMeaningfulLessonContent({
    content: params.content,
    contentJson: params.contentJson,
    resources: params.resources,
  });
  const resourcesValid =
    !Array.isArray(params.resources) ||
    params.resources.every((r) => Boolean(r?.title && r.title.trim().length > 0));

  const wantsSchedule = params.status === "scheduled";
  const parsedSchedule = params.scheduledPublishDate
    ? new Date(params.scheduledPublishDate)
    : null;
  const scheduleOk =
    !wantsSchedule || (parsedSchedule !== null && !Number.isNaN(parsedSchedule.getTime()));

  const headingCount =
    jsonCountHeadings(params.contentJson) ||
    (typeof params.content === "string"
      ? (params.content.match(/<h[23][\s>]/gi) || []).length
      : 0);

  const hasDuplicateOrder =
    typeof params.order === "number" &&
    Number.isFinite(params.order) &&
    Array.isArray(params.siblingOrders) &&
    params.siblingOrders.includes(params.order);

  const legacyBlogCanonical = isLegacyAutoBlogCanonical(params.canonicalUrl, params.slug);

  const items: LessonChecklistItem[] = [
    { key: "title", label: "Title", level: "blocker", ok: titleOk },
    { key: "slug", label: "URL slug", level: "blocker", ok: slugOk },
    { key: "subject", label: "Course selected", level: "blocker", ok: subjectOk },
    { key: "chapter", label: "Chapter placement", level: "blocker", ok: chapterOk },
    { key: "content", label: "Lesson content or resource", level: "blocker", ok: contentOk },
    { key: "resources", label: "Resource titles present", level: "blocker", ok: resourcesValid },
    ...(wantsSchedule
      ? [
          {
            key: "schedule",
            label: "Valid schedule date",
            level: "blocker" as const,
            ok: scheduleOk,
          },
        ]
      : []),
    {
      key: "headings",
      label: "Section headings (H2/H3)",
      level: "warning",
      ok: headingCount > 0,
      detail: headingCount === 0 ? "No H2/H3 headings yet — outline will stay hidden." : undefined,
    },
    ...(hasDuplicateOrder
      ? [
          {
            key: "order_tie",
            label: "Duplicate lesson order",
            level: "warning" as const,
            ok: false,
            detail: `Order ${params.order} is already used by another lesson in this module.`,
          },
        ]
      : []),
    ...(legacyBlogCanonical
      ? [
          {
            key: "legacy_canonical",
            label: "Legacy /blog/ canonical URL detected",
            level: "warning" as const,
            ok: false,
            detail: "Clear canonical URL so metadata resolves to /courses/… automatically.",
          },
        ]
      : []),
  ];

  return {
    items,
    blockers: items.filter((i) => i.level === "blocker" && !i.ok),
    warnings: items.filter((i) => i.level === "warning" && !i.ok),
  };
}

/**
 * Detects the exact legacy auto-generated canonical pattern `/blog/{sameLessonSlug}`.
 */
export function isLegacyAutoBlogCanonical(
  canonicalUrl: string | null | undefined,
  lessonSlug: string | null | undefined,
): boolean {
  if (!canonicalUrl || !lessonSlug) return false;
  const trimmed = canonicalUrl.trim();
  const slug = lessonSlug.trim();
  if (!trimmed || !slug) return false;
  try {
    const parsed = new URL(trimmed, "https://www.cswithbs.com");
    return parsed.pathname === `/blog/${slug}`;
  } catch {
    return trimmed.endsWith(`/blog/${slug}`);
  }
}

/**
 * Resolves the canonical URL for a lesson page.
 * Blank storage -> default `{siteOrigin}/courses/{courseSlug}/{lessonSlug}`.
 * Deliberate overrides are preserved.
 */
export function resolveLessonCanonicalUrl(params: {
  canonicalUrl?: string | null;
  courseSlug: string;
  lessonSlug: string;
  siteUrl?: string;
}): string {
  const override = typeof params.canonicalUrl === "string" ? params.canonicalUrl.trim() : "";
  if (override) return override;
  const origin = (
    params.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "https://www.cswithbs.com"
  ).replace(/\/+$/, "");
  return `${origin}/courses/${params.courseSlug}/${params.lessonSlug}`;
}
