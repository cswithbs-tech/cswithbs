"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import {
  isSensitiveAnalyticsPath,
  sanitizeAnalyticsPath,
  sanitizeAnalyticsReferrer,
} from "@/lib/analytics-sanitize";

export default function ClientTracker() {
  const pathname = usePathname();

  useEffect(() => {
    // Skip admin, staff, auth, profile, and token-bearing newsletter routes completely
    if (!pathname || isSensitiveAnalyticsPath(pathname)) {
      return;
    }

    // Generate or retrieve persistent visitor ID
    let visitorId = localStorage.getItem("cswithbs_visitor_id");
    if (!visitorId) {
      visitorId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `v_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      localStorage.setItem("cswithbs_visitor_id", visitorId);
    }

    const sanitized = sanitizeAnalyticsPath(pathname);
    if (sanitized.isSensitive) return;

    // Deduplicate using sanitized pathname ONLY (never store query tokens in sessionStorage)
    try {
      const cacheKey = `cswithbs_trk_${sanitized.pathname}`;
      const lastTracked = sessionStorage.getItem(cacheKey);
      const now = Date.now();
      if (lastTracked && now - parseInt(lastTracked, 10) < 30 * 60 * 1000) {
        return;
      }
      sessionStorage.setItem(cacheKey, now.toString());
    } catch {
      // Ignore storage errors in private browsing
    }

    // Skip obvious automated headless browsers client-side too
    if (typeof navigator !== "undefined" && navigator.webdriver) {
      return;
    }

    const safeReferrer = sanitizeAnalyticsReferrer(
      typeof document !== "undefined" ? document.referrer : "",
    );

    // Send ONLY sanitized pathname and origin-only referrer (no raw URLs or tokens)
    const payload = JSON.stringify({
      path: sanitized.pathname,
      referrer: safeReferrer,
      visitorId,
    });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/track", blob);
    } else {
      fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  }, [pathname]);

  return null;
}
