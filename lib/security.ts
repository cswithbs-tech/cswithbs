import sanitizeHtml from "sanitize-html";

/**
 * Shared security, input sanitization, rate-limiting, and field-whitelisting helpers.
 */

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();
const MAX_RATE_LIMIT_ENTRIES = 5000;

/**
 * Escapes special RegExp metacharacters so user strings are safe inside RegExp / MongoDB $regex.
 */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Escapes HTML special characters for safe interpolation in email/HTML templates.
 */
export function escapeHtml(input: unknown): string {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Validates that a user-provided URL uses a safe scheme (https:, http:, or relative / path).
 */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Extracts a clean object containing only explicitly allowed fields.
 */
export function pickAllowedFields<T extends Record<string, unknown>>(
  source: Record<string, unknown>,
  allowedFields: readonly string[],
): Partial<T> {
  const result: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (
      Object.prototype.hasOwnProperty.call(source, key) &&
      source[key] !== undefined
    ) {
      result[key] = source[key];
    }
  }
  return result as Partial<T>;
}

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_REGEX = /^[0-9a-fA-F:]{2,45}$/;

function sanitizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 45) return null;
  if (IPV4_REGEX.test(trimmed)) {
    const valid = trimmed.split(".").every((octet) => Number(octet) <= 255);
    return valid ? trimmed : null;
  }
  if (trimmed.includes(":") && IPV6_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return null;
}

/**
 * Extracts a validated client IP address from trusted platform headers.
 * - `cf-connecting-ip` is honored ONLY when `TRUST_CF_HEADERS=true`.
 * - On Vercel (`VERCEL=1`), trusts Vercel edge-managed `x-vercel-forwarded-for` / `x-real-ip`,
 *   falling back to the right-most valid entry of `x-forwarded-for` (never a client-spoofed left-most entry).
 * - On other hosts, proxy headers are honored only when `TRUST_PROXY_HEADERS=true` (or non-production dev).
 */
export function getClientIp(request: Request): string {
  if (process.env.TRUST_CF_HEADERS === "true") {
    const cfIp = sanitizeIpCandidate(request.headers.get("cf-connecting-ip"));
    if (cfIp) return cfIp;
  }

  const isVercel = process.env.VERCEL === "1";
  const trustProxy =
    isVercel ||
    process.env.TRUST_PROXY_HEADERS === "true" ||
    process.env.NODE_ENV !== "production";

  if (trustProxy) {
    if (isVercel) {
      const vercelFwd = request.headers.get("x-vercel-forwarded-for");
      if (vercelFwd) {
        const ip = sanitizeIpCandidate(vercelFwd.split(",")[0]);
        if (ip) return ip;
      }
    }

    const realIp = sanitizeIpCandidate(request.headers.get("x-real-ip"));
    if (realIp) return realIp;

    const forwardedFor = request.headers.get("x-forwarded-for");
    if (forwardedFor) {
      const parts = forwardedFor.split(",");
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const ip = sanitizeIpCandidate(parts[i]);
        if (ip) return ip;
      }
    }
  }

  return "127.0.0.1";
}

/**
 * Lightweight sliding-window in-memory rate limiter for API burst protection.
 * Note: Per-instance in serverless environments; pair with Cloudflare WAF for global edge limits.
 */
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();

  if (rateLimitStore.size > MAX_RATE_LIMIT_ENTRIES) {
    for (const [k, entry] of rateLimitStore.entries()) {
      if (entry.resetAt <= now) {
        rateLimitStore.delete(k);
      }
    }
  }

  const existing = rateLimitStore.get(key);
  if (!existing || existing.resetAt <= now) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowMs });
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - 1),
      retryAfterSeconds: Math.ceil(windowMs / 1000),
    };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - existing.count),
    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

/**
 * Thrown by `readBodyWithinLimit` when a request stream exceeds the byte cap.
 */
export class PayloadTooLargeError extends Error {
  constructor(message = "Payload too large") {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

/**
 * Reads a Request body stream up to `maxBytes` even when `Content-Length` is missing.
 * Cancels the stream immediately if the limit is exceeded so memory stays bounded.
 */
export async function readBodyWithinLimit(
  req: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!req.body) {
    return new Uint8Array(0);
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

/**
 * Validates file signatures (magic bytes) for images and PDFs.
 * Never trusts client-provided MIME type or filename extension alone.
 */
export function isValidUploadMagicBytes(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 12) return false;

  if (mimeType === "application/pdf") {
    return (
      buf[0] === 0x25 &&
      buf[1] === 0x50 &&
      buf[2] === 0x44 &&
      buf[3] === 0x46 &&
      buf[4] === 0x2d
    ); // %PDF-
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG: 89 50 4E 47
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return true;
  }
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return true;
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return true;
  }
  // AVIF / HEIF: ....ftyp + valid image brand
  if (
    buf[4] === 0x66 &&
    buf[5] === 0x74 &&
    buf[6] === 0x79 &&
    buf[7] === 0x70
  ) {
    const brand = buf.subarray(8, 12).toString("ascii").toLowerCase();
    return [
      "avif",
      "avis",
      "heic",
      "heix",
      "hevc",
      "hevx",
      "mif1",
      "msf1",
    ].includes(brand);
  }
  return false;
}

/**
 * Strict allowlist HTML sanitizer built on `sanitize-html`.
 * Preserves legitimate TipTap educational content (tables, code blocks, images,
 * KaTeX/math spans, formatting, and YouTube embeds) while eliminating XSS vectors.
 */
export function sanitizeHtmlContent(html: string): string {
  if (!html || typeof html !== "string") return "";

  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "img",
      "figure",
      "figcaption",
      "span",
      "div",
      "pre",
      "code",
      "u",
      "s",
      "del",
      "ins",
      "sub",
      "sup",
      "mark",
      "hr",
      "br",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "colgroup",
      "col",
      "iframe",
      "input",
      "label",
    ]),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      "*": ["class", "style", "id", "data-*", "dir", "aria-label"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "srcset", "alt", "title", "width", "height", "loading"],
      iframe: [
        "src",
        "width",
        "height",
        "frameborder",
        "allow",
        "allowfullscreen",
        "title",
        "loading",
      ],
      th: ["colspan", "rowspan", "scope", "align"],
      td: ["colspan", "rowspan", "align"],
      input: ["type", "checked", "disabled"],
      code: ["class"],
      pre: ["class"],
      div: ["class", "style", "data-*"],
      span: ["class", "style", "data-*"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: {
      img: ["http", "https"],
      iframe: ["https"],
    },
    allowedIframeHostnames: [
      "www.youtube.com",
      "youtube.com",
      "www.youtube-nocookie.com",
      "player.vimeo.com",
    ],
    allowedStyles: {
      "*": {
        color: [/^#[0-9a-fA-F]{3,8}$/, /^rgb\(/, /^rgba\(/, /^var\(--[a-zA-Z0-9-]+\)$/],
        "background-color": [
          /^#[0-9a-fA-F]{3,8}$/,
          /^rgb\(/,
          /^rgba\(/,
          /^var\(--[a-zA-Z0-9-]+\)$/,
        ],
        "text-align": [/^(left|right|center|justify)$/],
        "font-weight": [/^[0-9]+$/, /^(bold|normal|lighter|bolder)$/],
        "font-style": [/^(italic|normal|oblique)$/],
        "text-decoration": [/^(underline|line-through|none)$/],
      },
    },
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          ...(attribs.target === "_blank"
            ? { rel: "noopener noreferrer" }
            : {}),
        },
      }),
      input: (tagName, attribs) => ({
        tagName,
        attribs:
          attribs.type === "checkbox"
            ? { type: "checkbox", ...(attribs.checked !== undefined ? { checked: "" } : {}), disabled: "" }
            : { type: "hidden" },
      }),
    },
    disallowedTagsMode: "discard",
  });
}
