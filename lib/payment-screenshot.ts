import { isAdmin, type AuthUserLike } from "./authz";

export interface PaymentScreenshotMeta {
  _id?: unknown;
  screenshotUrl?: string | null;
  screenshotPublicId?: string | null;
}

/**
 * Allows only the submitting student or an ADMIN / SUPER_ADMIN to view a payment proof.
 */
export function canViewPaymentScreenshot(
  viewer: AuthUserLike | null | undefined,
  ownerUserId: string | null | undefined,
): boolean {
  if (!viewer?.id) return false;
  if (isAdmin(viewer)) return true;
  return Boolean(ownerUserId && String(viewer.id) === String(ownerUserId));
}

/**
 * Returns the internal auth-checked screenshot endpoint when a proof exists,
 * preventing raw Cloudinary URLs from leaking in API responses.
 */
export function getPaymentScreenshotApiUrl(
  doc: PaymentScreenshotMeta,
): string {
  const hasProof = Boolean(
    (doc.screenshotPublicId && doc.screenshotPublicId.trim()) ||
      (doc.screenshotUrl && doc.screenshotUrl.trim()),
  );
  if (!hasProof || !doc._id) return "";
  return `/api/payments/${encodeURIComponent(String(doc._id))}/screenshot`;
}

/**
 * Validates that a legacy screenshot URL points strictly to HTTPS Cloudinary.
 */
export function isSafeLegacyCloudinaryUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "res.cloudinary.com"
    );
  } catch {
    return false;
  }
}
