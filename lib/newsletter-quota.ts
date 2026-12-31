import {
  formatNextUtcResetIst,
  getNewsletterQuotaConfig,
  getUtcDateKey,
  getUtcMonthKey,
  NewsletterQuotaConfig,
} from "./newsletter-config";

export interface ProviderUsageSnapshot {
  ok: true;
  sentToday: number;
  receivedToday: number;
  sentThisMonth: number;
  sentTodayIds?: string[];
  sentThisMonthIds?: string[];
  fetchedAt: string;
  recentActivity: Array<{
    id: string;
    to: string;
    from: string;
    subject: string;
    createdAt: string;
    status: string;
    isTest: boolean;
  }>;
}

export interface ProviderUsageFailure {
  ok: false;
  reason: string;
}

export interface QuotaSummary {
  available: boolean;
  unavailableReason: string;
  dailyLimit: number;
  monthlyLimit: number;
  transactionalReserve: number;
  maxBatchSize: number;
  sentToday: number;
  receivedToday: number;
  sentThisMonth: number;
  reservedToday: number;
  reservedThisMonth: number;
  totalUsedToday: number;
  remainingDaily: number;
  remainingMonthly: number;
  safeCapacity: number;
  percentDailyUsed: number;
  resetTime: string;
  nextResetIso: string;
  hoursUntilReset: number;
  fetchedAt: string;
  recentActivity: ProviderUsageSnapshot["recentActivity"];
}

export type QuotaFetcher = (now: Date) => Promise<ProviderUsageSnapshot | ProviderUsageFailure>;

/**
 * Computes conservative newsletter capacity from provider usage + active reservations.
 * Fails CLOSED: if provider usage is unavailable, stale, or ambiguous, safeCapacity = 0.
 */
export function computeQuotaSummary(params: {
  usage: ProviderUsageSnapshot | ProviderUsageFailure;
  reservedToday: number;
  reservedThisMonth: number;
  config?: NewsletterQuotaConfig;
  now?: Date;
}): QuotaSummary {
  const now = params.now || new Date();
  const config = params.config || getNewsletterQuotaConfig();
  const reset = formatNextUtcResetIst(now);

  if (!params.usage.ok) {
    return {
      available: false,
      unavailableReason: params.usage.reason,
      dailyLimit: config.dailyLimit,
      monthlyLimit: config.monthlyLimit,
      transactionalReserve: config.transactionalReserve,
      maxBatchSize: config.maxBatchSize,
      sentToday: 0,
      receivedToday: 0,
      sentThisMonth: 0,
      reservedToday: params.reservedToday,
      reservedThisMonth: params.reservedThisMonth,
      totalUsedToday: params.reservedToday,
      remainingDaily: 0,
      remainingMonthly: 0,
      safeCapacity: 0,
      percentDailyUsed: 0,
      resetTime: reset.display,
      nextResetIso: reset.nextResetIso,
      hoursUntilReset: reset.hoursUntilReset,
      fetchedAt: now.toISOString(),
      recentActivity: [],
    };
  }

  const totalUsedToday =
    params.usage.sentToday + params.usage.receivedToday + Math.max(0, params.reservedToday);
  const totalUsedMonth =
    params.usage.sentThisMonth + Math.max(0, params.reservedThisMonth);

  const remainingDaily = Math.max(0, config.dailyLimit - totalUsedToday);
  const remainingMonthly = Math.max(0, config.monthlyLimit - totalUsedMonth);
  const remainingAfterReserve = Math.max(0, remainingDaily - config.transactionalReserve);
  const safeCapacity = Math.min(remainingAfterReserve, remainingMonthly);

  return {
    available: true,
    unavailableReason: "",
    dailyLimit: config.dailyLimit,
    monthlyLimit: config.monthlyLimit,
    transactionalReserve: config.transactionalReserve,
    maxBatchSize: config.maxBatchSize,
    sentToday: params.usage.sentToday,
    receivedToday: params.usage.receivedToday,
    sentThisMonth: params.usage.sentThisMonth,
    reservedToday: Math.max(0, params.reservedToday),
    reservedThisMonth: Math.max(0, params.reservedThisMonth),
    totalUsedToday,
    remainingDaily,
    remainingMonthly,
    safeCapacity,
    percentDailyUsed: Math.min(100, Math.round((totalUsedToday / config.dailyLimit) * 100)),
    resetTime: reset.display,
    nextResetIso: reset.nextResetIso,
    hoursUntilReset: reset.hoursUntilReset,
    fetchedAt: params.usage.fetchedAt,
    recentActivity: params.usage.recentActivity,
  };
}

/**
 * Default live Resend usage fetcher (paginated, bounded to prevent runaway Vercel CPU).
 */
export async function fetchResendUsage(
  resendClient: {
    emails: {
      list: (opts: { limit: number; after?: string }) => Promise<unknown>;
      receiving?: { list: (opts: { limit: number }) => Promise<unknown> };
    };
  } | null,
  now: Date = new Date(),
): Promise<ProviderUsageSnapshot | ProviderUsageFailure> {
  if (!resendClient) {
    return { ok: false, reason: "Resend API key is not configured." };
  }

  const todayKey = getUtcDateKey(now);
  const monthKey = getUtcMonthKey(now);

  try {
    const allSent: Array<{
      id?: string;
      to?: string | string[];
      from?: string;
      subject?: string;
      created_at?: string;
      last_event?: string;
    }> = [];
    let cursor: string | undefined;
    const MAX_PAGES = 10; // bounded for Vercel (max 1,000 recent emails per check)
    let hitMonthBoundary = false;

    for (let page = 0; page < MAX_PAGES; page++) {
      const res = (await resendClient.emails.list({
        limit: 100,
        ...(cursor ? { after: cursor } : {}),
      })) as {
        error?: { message?: string } | null;
        data?: { data?: unknown; has_more?: boolean } | unknown[];
      };

      if (res?.error) {
        return { ok: false, reason: `Provider usage check failed: ${res.error.message || "unknown error"}` };
      }

      const dataObj = res?.data;
      const rawItems = Array.isArray(dataObj)
        ? dataObj
        : dataObj && typeof dataObj === "object" && Array.isArray((dataObj as { data?: unknown }).data)
          ? ((dataObj as { data: unknown[] }).data)
          : null;

      if (rawItems === null) {
        return {
          ok: false,
          reason: "Provider usage response was malformed. Bulk sending is paused until usage can be verified.",
        };
      }

      if (rawItems.length === 0) {
        hitMonthBoundary = true;
        break;
      }

      for (const raw of rawItems) {
        if (!raw || typeof raw !== "object") {
          return {
            ok: false,
            reason: "Provider usage response contained an invalid entry. Bulk sending is paused.",
          };
        }
        const item = raw as {
          id?: string;
          to?: string | string[];
          from?: string;
          subject?: string;
          created_at?: string;
          last_event?: string;
        };
        if (typeof item.created_at !== "string" || Number.isNaN(Date.parse(item.created_at))) {
          return {
            ok: false,
            reason: "Provider usage response had a missing or invalid timestamp. Bulk sending is paused.",
          };
        }
        allSent.push(item);
      }

      const lastItem = allSent[allSent.length - 1];
      if (!lastItem.created_at!.startsWith(monthKey)) {
        hitMonthBoundary = true;
        break;
      }

      const hasMore = !Array.isArray(dataObj) && Boolean((dataObj as { has_more?: boolean })?.has_more);
      if (!hasMore) {
        hitMonthBoundary = true;
        break;
      }
      if (!lastItem.id) {
        return {
          ok: false,
          reason: "Provider usage pagination cursor was missing while more current-month records remain.",
        };
      }
      cursor = lastItem.id;
    }

    if (!hitMonthBoundary) {
      return {
        ok: false,
        reason:
          "Monthly provider usage exceeds the bounded 1,000-email scan window. Usage could not be verified completely; bulk sending is paused.",
      };
    }

    let receivedToday = 0;
    if (resendClient.emails.receiving?.list) {
      try {
        const recRes = (await resendClient.emails.receiving.list({ limit: 100 })) as {
          data?: { data?: Array<{ created_at?: string }> } | Array<{ created_at?: string }>;
        };
        const recItems = Array.isArray(recRes?.data)
          ? recRes.data
          : Array.isArray(recRes?.data?.data)
            ? recRes.data.data
            : [];
        receivedToday = recItems.filter((item) => item.created_at?.startsWith(todayKey)).length;
      } catch {
        // Receiving endpoint optional on some plans; do not fail whole quota check
      }
    }

    const sentTodayItems = allSent.filter((item) => item.created_at?.startsWith(todayKey));
    const sentThisMonthItems = allSent.filter((item) => item.created_at?.startsWith(monthKey));
    const sentToday = sentTodayItems.length;
    const sentThisMonth = sentThisMonthItems.length;
    const sentTodayIds = sentTodayItems.map((item) => String(item.id || "")).filter(Boolean);
    const sentThisMonthIds = sentThisMonthItems.map((item) => String(item.id || "")).filter(Boolean);

    const recentActivity = allSent.slice(0, 15).map((item) => ({
      id: item.id || "",
      to: Array.isArray(item.to) ? item.to.join(", ") : String(item.to || ""),
      from: String(item.from || ""),
      subject: String(item.subject || "(No Subject)"),
      createdAt: String(item.created_at || ""),
      status: String(item.last_event || "sent"),
      isTest: String(item.subject || "").toLowerCase().includes("[test"),
    }));

    return {
      ok: true,
      sentToday,
      receivedToday,
      sentThisMonth,
      sentTodayIds,
      sentThisMonthIds,
      fetchedAt: now.toISOString(),
      recentActivity,
    };
  } catch {
    return {
      ok: false,
      reason: "Could not verify current email provider usage. Bulk sending is paused until usage can be confirmed.",
    };
  }
}
