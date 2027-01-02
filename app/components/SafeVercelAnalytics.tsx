"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { sanitizeVercelAnalyticsUrl } from "@/lib/analytics-sanitize";

export function SafeVercelAnalytics() {
  return (
    <Analytics
      beforeSend={(event: BeforeSendEvent) => {
        const sanitized = sanitizeVercelAnalyticsUrl(event.url);
        if (!sanitized) return null;
        return { ...event, url: sanitized };
      }}
    />
  );
}
