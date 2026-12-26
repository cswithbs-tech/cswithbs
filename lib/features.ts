import { NextResponse } from "next/server";

/**
 * Central feature flags for modules temporarily disabled until a future upgrade.
 * Flipping these back to `true` in `lib/feature-flags.ts` re-enables the corresponding API routes and UI guards.
 */
export {
  AI_FEATURES_ENABLED,
  CRON_JOBS_ENABLED,
  CUSTOM_TRACKING_ENABLED,
  RAZORPAY_ENABLED,
} from "./feature-flags";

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
