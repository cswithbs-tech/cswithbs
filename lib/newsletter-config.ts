export const NEWSLETTER_TOPICS = [
  {
    key: "digest",
    label: "Weekly Digest",
    description: "Curated CS articles, guides, and exam prep highlights.",
  },
  {
    key: "courses",
    label: "Courses & Study Notes",
    description: "New chapters, PDFs, and structured semester materials.",
  },
  {
    key: "research",
    label: "Research Spotlight",
    description: "Peer-reviewed AI/ML breakdowns and research notes.",
  },
  {
    key: "announcements",
    label: "Announcements",
    description: "Important platform notices and academic updates.",
  },
  {
    key: "seasonal",
    label: "Seasonal Greetings",
    description: "New Year, exam season, and community greetings.",
  },
] as const;

export type NewsletterTopic = (typeof NEWSLETTER_TOPICS)[number]["key"];

export const NEWSLETTER_TOPIC_SET = new Set<string>(
  NEWSLETTER_TOPICS.map((t) => t.key),
);

export const DEFAULT_SUBSCRIBER_TOPICS: NewsletterTopic[] = [
  "digest",
  "courses",
  "announcements",
];

export const NEWSLETTER_LOCK_TTL_MS = 10 * 60 * 1000;
export const CONFIRM_TOKEN_TTL_MS = 48 * 60 * 60 * 1000; // 48 hours

export function getSiteUrl(): string {
  return (
    process.env.EMAIL_SITE_URL ||
    process.env.NEXTAUTH_URL ||
    "https://www.cswithbs.com"
  ).replace(/\/+$/, "");
}

export function isPreviewDeployment(): boolean {
  return process.env.VERCEL_ENV === "preview";
}

/**
 * Newsletter-only kill switch.
 * Defaults to `false` so live bulk sends stay disabled until the owner
 * explicitly enables `NEWSLETTER_SENDING_ENABLED=true` after rollout checks.
 * Preview deployments can NEVER send to live subscriber lists.
 */
export function isNewsletterSendingEnabled(): boolean {
  if (isPreviewDeployment()) return false;
  return process.env.NEWSLETTER_SENDING_ENABLED === "true";
}

export interface NewsletterQuotaConfig {
  dailyLimit: number;
  monthlyLimit: number;
  transactionalReserve: number;
  maxBatchSize: number;
  resetTimezone: string;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0 || n > max) return fallback;
  return n;
}

export function getNewsletterQuotaConfig(): NewsletterQuotaConfig {
  const dailyLimit = parsePositiveInt(process.env.NEWSLETTER_DAILY_LIMIT, 100, 1, 100_000);
  const monthlyLimit = parsePositiveInt(process.env.NEWSLETTER_MONTHLY_LIMIT, 3000, 1, 3_000_000);
  const transactionalReserve = parseNonNegativeInt(
    process.env.NEWSLETTER_TRANSACTIONAL_RESERVE,
    20,
    Math.max(0, dailyLimit - 1),
  );
  const maxBatchSize = parsePositiveInt(
    process.env.NEWSLETTER_MAX_BATCH_SIZE,
    50,
    1,
    100, // Resend batch API limit per chunk
  );

  return {
    dailyLimit,
    monthlyLimit,
    transactionalReserve,
    maxBatchSize,
    resetTimezone: "Asia/Kolkata",
  };
}

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

export function getUtcMonthKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 7); // YYYY-MM
}

export function formatNextUtcResetIst(now: Date = new Date()): {
  nextResetIso: string;
  display: string;
  hoursUntilReset: number;
} {
  const nextReset = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0),
  );
  const hoursUntilReset = Math.max(
    0,
    Math.round(((nextReset.getTime() - now.getTime()) / (1000 * 60 * 60)) * 10) / 10,
  );
  const istLabel = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(nextReset);

  return {
    nextResetIso: nextReset.toISOString(),
    display: `00:00 UTC (${istLabel} IST)`,
    hoursUntilReset,
  };
}

export function sanitizeTopics(raw: unknown): NewsletterTopic[] {
  if (!Array.isArray(raw)) return [];
  const clean = new Set<NewsletterTopic>();
  for (const item of raw) {
    if (typeof item === "string") {
      const k = item.trim().toLowerCase();
      if (NEWSLETTER_TOPIC_SET.has(k)) {
        clean.add(k as NewsletterTopic);
      }
    }
  }
  return Array.from(clean);
}

export function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export const STRICT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(raw: unknown): boolean {
  const email = normalizeEmail(raw);
  return email.length > 3 && email.length <= 254 && STRICT_EMAIL_REGEX.test(email);
}
