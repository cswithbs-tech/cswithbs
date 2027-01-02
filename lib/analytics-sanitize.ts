const SENSITIVE_PATH_PREFIXES = [
  "/admin",
  "/writers-hub",
  "/api",
  "/_next",
  "/newsletter/confirm",
  "/newsletter/preferences",
  "/unsubscribe",
  "/login",
  "/signup",
  "/profile",
];

const MAX_PATH_LENGTH = 300;
const MAX_UTM_LENGTH = 100;

/**
 * Returns true if the given pathname should NEVER enter analytics,
 * deduplication keys, or third-party pageview trackers (token-bearing / private routes).
 */
export function isSensitiveAnalyticsPath(pathname: string | null | undefined): boolean {
  if (!pathname || typeof pathname !== "string") return true;
  const clean = pathname.trim().toLowerCase().split("?")[0].split("#")[0];
  if (!clean.startsWith("/")) return true;
  return SENSITIVE_PATH_PREFIXES.some(
    (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
  );
}

/**
 * Extracts pathname ONLY (zero query string, zero fragment) and bounded UTM fields.
 * Never returns raw URLs with tokens, emails, or arbitrary parameters.
 */
export function sanitizeAnalyticsPath(rawPath: string | null | undefined): {
  pathname: string;
  isSensitive: boolean;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
} {
  if (!rawPath || typeof rawPath !== "string") {
    return {
      pathname: "/",
      isSensitive: true,
      utmSource: "",
      utmMedium: "",
      utmCampaign: "",
    };
  }

  const trimmed = rawPath.trim().slice(0, 1000);
  let pathname = "/";
  let utmSource = "";
  let utmMedium = "";
  let utmCampaign = "";

  try {
    const parsed = new URL(trimmed, "https://cswithbs.invalid");
    pathname = parsed.pathname || "/";
    utmSource = (parsed.searchParams.get("utm_source") || "")
      .replace(/[^\w.\-]/g, "")
      .slice(0, MAX_UTM_LENGTH);
    utmMedium = (parsed.searchParams.get("utm_medium") || "")
      .replace(/[^\w.\-]/g, "")
      .slice(0, MAX_UTM_LENGTH);
    utmCampaign = (parsed.searchParams.get("utm_campaign") || "")
      .replace(/[^\w.\-]/g, "")
      .slice(0, MAX_UTM_LENGTH);
  } catch {
    pathname = trimmed.split("?")[0].split("#")[0] || "/";
  }

  pathname = pathname.slice(0, MAX_PATH_LENGTH);
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;

  const isSensitive = isSensitiveAnalyticsPath(pathname);
  return {
    pathname,
    isSensitive,
    utmSource: isSensitive ? "" : utmSource,
    utmMedium: isSensitive ? "" : utmMedium,
    utmCampaign: isSensitive ? "" : utmCampaign,
  };
}

/**
 * Reduces external referrers to origin ONLY (e.g. `https://www.google.com`).
 * Strips full paths, query strings, and fragments that may contain tokens or emails.
 */
export function sanitizeAnalyticsReferrer(rawReferrer: string | null | undefined): string {
  if (!rawReferrer || typeof rawReferrer !== "string") return "";
  const trimmed = rawReferrer.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.origin.slice(0, 200);
  } catch {
    return "";
  }
}

/**
 * Sanitizes a Vercel Analytics URL event: drops sensitive routes and strips
 * query strings and fragments from normal routes.
 */
export function sanitizeVercelAnalyticsUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, "https://www.cswithbs.com");
    if (isSensitiveAnalyticsPath(parsed.pathname)) {
      return null;
    }
    return `${parsed.origin}${parsed.pathname}`.slice(0, 500);
  } catch {
    return null;
  }
}
