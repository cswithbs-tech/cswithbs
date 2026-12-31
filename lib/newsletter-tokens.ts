import crypto from "node:crypto";
import { CONFIRM_TOKEN_TTL_MS, getSiteUrl } from "./newsletter-config";

function getTokenSecret(): string {
  const secret =
    process.env.NEWSLETTER_TOKEN_SECRET?.trim() ||
    process.env.NEXTAUTH_SECRET?.trim() ||
    "";
  if (!secret) {
    // Throw rather than falling back to a hardcoded predictable secret in production
    if (process.env.NODE_ENV === "production") {
      throw new Error("NEWSLETTER_TOKEN_SECRET (or NEXTAUTH_SECRET) must be configured.");
    }
    return "dev-only-newsletter-token-secret-do-not-use-in-prod";
  }
  return secret;
}

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

/**
 * Generates a random expiring single-use confirmation token for double opt-in.
 * Store ONLY `tokenHash` in MongoDB.
 */
export function createConfirmationToken(): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken),
    expiresAt: new Date(Date.now() + CONFIRM_TOKEN_TTL_MS),
  };
}

/**
 * Creates a stable, unforgeable, opaque recipient token (NO raw email in URL).
 * Format: `<subscriberId>.<version>.<hmacSig>`
 */
export function signRecipientToken(
  subscriberId: string,
  tokenVersion: number = 1,
  secretOverride?: string,
): string {
  const secret = secretOverride || getTokenSecret();
  const payload = `${subscriberId}.${tokenVersion}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`cswithbs-newsletter:${payload}`)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyRecipientToken(
  rawToken: string,
  secretOverride?: string,
): { valid: true; subscriberId: string; tokenVersion: number } | { valid: false } {
  if (typeof rawToken !== "string") return { valid: false };
  const parts = rawToken.trim().split(".");
  if (parts.length !== 3) return { valid: false };

  const [subscriberId, versionStr, providedSig] = parts;
  if (!/^[a-fA-F0-9]{24}$/.test(subscriberId)) return { valid: false };
  if (!/^\d+$/.test(versionStr)) return { valid: false };
  if (!providedSig || providedSig.length < 16 || providedSig.length > 128) {
    return { valid: false };
  }

  const tokenVersion = Number.parseInt(versionStr, 10);
  const expectedToken = signRecipientToken(subscriberId, tokenVersion, secretOverride);
  const expectedSig = expectedToken.split(".")[2];

  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }

  return { valid: true, subscriberId, tokenVersion };
}

export function buildConfirmUrl(rawToken: string, siteUrl: string = getSiteUrl()): string {
  return `${siteUrl}/newsletter/confirm?token=${encodeURIComponent(rawToken)}`;
}

export function buildUnsubscribeUrl(recipientToken: string, siteUrl: string = getSiteUrl()): string {
  return `${siteUrl}/unsubscribe?token=${encodeURIComponent(recipientToken)}`;
}

export function buildOneClickUnsubscribeApiUrl(
  recipientToken: string,
  siteUrl: string = getSiteUrl(),
): string {
  return `${siteUrl}/api/unsubscribe?token=${encodeURIComponent(recipientToken)}`;
}

export function buildPreferencesUrl(recipientToken: string, siteUrl: string = getSiteUrl()): string {
  return `${siteUrl}/newsletter/preferences?token=${encodeURIComponent(recipientToken)}`;
}

/**
 * RFC 8058 one-click unsubscribe headers for actual newsletter deliveries.
 */
export function buildListUnsubscribeHeaders(
  recipientToken: string,
  siteUrl: string = getSiteUrl(),
): Record<string, string> {
  const oneClickUrl = buildOneClickUnsubscribeApiUrl(recipientToken, siteUrl);
  return {
    "List-Unsubscribe": `<${oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
