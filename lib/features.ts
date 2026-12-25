import { NextResponse } from "next/server";

/**
 * Central feature flags for modules temporarily disabled until a future upgrade.
 * Flipping these back to `true` re-enables the corresponding API routes and UI guards.
 */
export const AI_FEATURES_ENABLED = false;
export const CRON_JOBS_ENABLED = false;
export const CUSTOM_TRACKING_ENABLED = false;
export const RAZORPAY_ENABLED = false;

/**
 * Standard 503 response returned by disabled feature endpoints.
 */
export function disabledFeatureResponse(featureName: string): NextResponse {
  return NextResponse.json(
    {
      disabled: true,
      error: `${featureName} is currently disabled until the next upgrade.`,
    },
    { status: 503 }
  );
}
