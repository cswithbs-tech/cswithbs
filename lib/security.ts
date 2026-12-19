/**
 * Shared security, input sanitization, rate-limiting, and field-whitelisting helpers.
 */

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();
const MAX_RATE_LIMIT_ENTRIES = 5000;

/**
 * Escapes special RegExp metacharacters so user strings are safe inside RegExp / MongoDB $regex.
 */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts a clean object containing only explicitly allowed fields.
 */
export function pickAllowedFields<T extends Record<string, unknown>>(
  source: Record<string, unknown>,
  allowedFields: readonly string[]
): Partial<T> {
  const result: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      result[key] = source[key];
    }
  }
  return result as Partial<T>;
}

/**
 * Extracts the client IP address from standard proxy / Vercel / Cloudflare headers.
 */
export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const realIp = request.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) return forwardedFor.split(',')[0].trim();
  return '127.0.0.1';
}

/**
 * Lightweight sliding-window in-memory rate limiter for API burst protection.
 * Note: Per-instance in serverless environments; pair with Cloudflare WAF for global edge limits.
 */
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();

  // Opportunistic pruning when map grows large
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
 * Strips high-risk active XSS vectors (<script>, <object>, <embed>, inline on* handlers, javascript: URIs)
 * while preserving rich article HTML such as KaTeX, Mermaid diagrams, and YouTube iframes.
 */
export function sanitizeHtmlContent(html: string): string {
  if (!html) return '';
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<(object|embed|applet|base|meta)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(object|embed|applet|base|meta)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|action|formaction)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html):[\s\S]*?\2/gi, '$1=$2#$2');
}
