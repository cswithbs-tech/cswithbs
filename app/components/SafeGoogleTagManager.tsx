"use client";

import { usePathname } from "next/navigation";
import { GoogleTagManager } from "@next/third-parties/google";
import { isSensitiveAnalyticsPath } from "@/lib/analytics-sanitize";

export function SafeGoogleTagManager({ gtmId }: { gtmId: string }) {
  const pathname = usePathname();
  if (!pathname || isSensitiveAnalyticsPath(pathname)) {
    return null;
  }
  return <GoogleTagManager gtmId={gtmId} />;
}
