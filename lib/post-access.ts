import { isStaff, normalizeRoles } from "./authz";
import { hasActiveProAccess } from "./pro-settings";

export interface PostAccessLike {
  isRestricted?: boolean | null;
  isFreePreview?: boolean | null;
  author?: { _id?: unknown; toString(): string } | string | null;
}

export interface PostViewerLike {
  id?: string | null;
  roles?: unknown;
  role?: unknown;
  isPremium?: boolean | null;
  premiumExpiryDate?: Date | string | null;
}

function extractAuthorId(author: PostAccessLike["author"]): string {
  if (!author) return "";
  if (typeof author === "string") return author;
  if (typeof author === "object" && "_id" in author && author._id != null) {
    return String(author._id);
  }
  return String(author);
}

/**
 * Returns true when a published post requires entitlement to read the full body.
 */
export function isPostPaywalled(post?: PostAccessLike | null): boolean {
  return Boolean(post?.isRestricted) && !Boolean(post?.isFreePreview);
}

/**
 * Checks whether `viewer` may read the full body of `post`.
 * - Unrestricted posts and `isFreePreview: true` posts are readable by everyone.
 * - Paywalled posts allow staff (WRITER/ADMIN/SUPER_ADMIN), the post author,
 *   or users with active PRO access (honoring `premiumExpiryDate` if present).
 */
export function canReadRestrictedPost(
  post: PostAccessLike | null | undefined,
  viewer: PostViewerLike | null | undefined,
): boolean {
  if (!isPostPaywalled(post)) return true;
  if (!viewer) return false;
  if (isStaff(viewer)) return true;

  const authorId = extractAuthorId(post?.author);
  if (viewer.id && authorId && String(viewer.id) === authorId) return true;

  return hasActiveProAccess({
    isPremium: viewer.isPremium,
    roles: normalizeRoles(viewer),
    premiumExpiryDate: viewer.premiumExpiryDate,
  });
}

/**
 * Removes full article body fields before returning a locked post response.
 */
export function redactRestrictedPost<
  T extends { content?: unknown; contentJson?: unknown },
>(post: T): Omit<T, "content" | "contentJson"> & {
  content: "";
  contentJson: null;
  isLocked: true;
} {
  return {
    ...post,
    content: "",
    contentJson: null,
    isLocked: true,
  };
}
