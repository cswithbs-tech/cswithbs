/**
 * Centralized publication-state rules for Posts and Notes.
 * Single source of truth for "published" vs "scheduled (lazy-published)" checks.
 */

export interface PublishableDocLike {
  status?: string | null;
  scheduledPublishDate?: Date | string | null;
}

/**
 * Returns a MongoDB filter matching documents that are currently live
 * (explicitly published OR scheduled with scheduledPublishDate <= now).
 */
export function buildPublishedFilter(now: Date = new Date()) {
  return {
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  };
}

/**
 * Returns the MongoDB filter for the public RSS feed:
 * live articles only, excluding `noindex` and `isRestricted` posts.
 */
export function buildPublicFeedFilter(now: Date = new Date()) {
  return {
    ...buildPublishedFilter(now),
    noindex: { $ne: true },
    isRestricted: { $ne: true },
  };
}

/**
 * Checks in memory whether a document is currently publicly live.
 */
export function isContentLive(
  doc?: PublishableDocLike | null,
  now: Date = new Date(),
): boolean {
  if (!doc) return false;
  if (doc.status === "published") return true;
  if (doc.status === "scheduled" && doc.scheduledPublishDate) {
    const dt = new Date(doc.scheduledPublishDate);
    return !Number.isNaN(dt.getTime()) && dt.getTime() <= now.getTime();
  }
  return false;
}
