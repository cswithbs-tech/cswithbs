import { isValidEmail, normalizeEmail } from "./newsletter-config";

export interface SubscriberLike {
  _id?: { toString(): string } | string;
  email?: string | null;
  active?: boolean | null;
  status?: string | null;
  consentStatus?: string | null;
  suppressionReason?: string | null;
  bounceType?: string | null;
  topics?: string[] | null;
}

export type ExclusionReason =
  | "invalid_email"
  | "complained"
  | "bounced"
  | "unsubscribed"
  | "suppressed"
  | "pending"
  | "legacy_unverified"
  | "topic_mismatch"
  | "already_sent";

export type EligibilityResult =
  | { eligible: true; emailNormalized: string }
  | { eligible: false; reason: ExclusionReason; emailNormalized: string };

/**
 * Authoritative server-side consent & suppression eligibility gate.
 * Used consistently across profile status, admin counts, audience preview,
 * approval, individual delivery, broadcast, and resume.
 *
 * - Never infers consent from source label, role, signup date, or `active` flag alone.
 * - ADMIN and SUPER_ADMIN accounts follow the exact same consent rules as members:
 *   no blanket exclusion and no auto-enrollment by role.
 */
export function evaluateSubscriberEligibility(
  sub: SubscriberLike | null | undefined,
  _adminEmails?: Set<string>,
  options: {
    audienceMode?: "all_confirmed" | "topic_segment";
    targetTopics?: string[];
    alreadySentEmails?: Set<string>;
  } = {},
): EligibilityResult {
  const emailNormalized = normalizeEmail(sub?.email);
  if (!sub || !isValidEmail(emailNormalized)) {
    return { eligible: false, reason: "invalid_email", emailNormalized };
  }

  const status = String(sub.status || "").toLowerCase();
  const consent = String(sub.consentStatus || "").toLowerCase();

  // Suppression & opt-outs are always authoritative
  if (status === "complained" || sub.suppressionReason === "complaint") {
    return { eligible: false, reason: "complained", emailNormalized };
  }
  if (
    status === "bounced" ||
    sub.bounceType === "hard" ||
    sub.suppressionReason === "hard_bounce"
  ) {
    return { eligible: false, reason: "bounced", emailNormalized };
  }
  if (status === "unsubscribed") {
    return { eligible: false, reason: "unsubscribed", emailNormalized };
  }
  if (status === "suppressed" || sub.suppressionReason === "admin_suppressed") {
    return { eligible: false, reason: "suppressed", emailNormalized };
  }

  // Migrated legacy records (`active: false, status: "pending", consentStatus: "legacy_unverified"`)
  // and genuine pending records must be classified accurately rather than collapsed into "unsubscribed".
  if (consent === "legacy_unverified" || sub.suppressionReason === "legacy_import_review") {
    return { eligible: false, reason: "legacy_unverified", emailNormalized };
  }
  if (status === "pending") {
    return { eligible: false, reason: "pending", emailNormalized };
  }
  if (sub.active === false) {
    return { eligible: false, reason: "unsubscribed", emailNormalized };
  }
  if (status !== "confirmed") {
    return { eligible: false, reason: "pending", emailNormalized };
  }
  if (consent !== "double_opt_in" && consent !== "explicit") {
    return { eligible: false, reason: "legacy_unverified", emailNormalized };
  }

  // Duplicate protection against prior campaign sends
  if (options.alreadySentEmails?.has(emailNormalized)) {
    return { eligible: false, reason: "already_sent", emailNormalized };
  }

  // Topic segment check
  if (
    options.audienceMode === "topic_segment" &&
    Array.isArray(options.targetTopics) &&
    options.targetTopics.length > 0
  ) {
    const subTopics = new Set(
      (Array.isArray(sub.topics) ? sub.topics : []).map((t) =>
        String(t).trim().toLowerCase(),
      ),
    );
    const matches = options.targetTopics.some((t) =>
      subTopics.has(String(t).trim().toLowerCase()),
    );
    if (!matches) {
      return { eligible: false, reason: "topic_mismatch", emailNormalized };
    }
  }

  return { eligible: true, emailNormalized };
}

export interface AudienceBreakdown {
  totalRecords: number;
  eligibleCount: number;
  exclusions: Record<ExclusionReason, number>;
  eligibleIds: string[];
  eligibleEmails: string[];
}

export function computeAudienceBreakdown(
  subscribers: SubscriberLike[],
  adminEmails?: Set<string>,
  options: {
    audienceMode?: "all_confirmed" | "topic_segment";
    targetTopics?: string[];
    alreadySentEmails?: Set<string>;
  } = {},
): AudienceBreakdown {
  const exclusions: Record<ExclusionReason, number> = {
    invalid_email: 0,
    complained: 0,
    bounced: 0,
    unsubscribed: 0,
    suppressed: 0,
    pending: 0,
    legacy_unverified: 0,
    topic_mismatch: 0,
    already_sent: 0,
  };
  const seenEmails = new Set<string>();
  const eligibleIds: string[] = [];
  const eligibleEmails: string[] = [];

  for (const sub of subscribers) {
    const res = evaluateSubscriberEligibility(sub, adminEmails, options);
    if (!res.eligible) {
      exclusions[res.reason] += 1;
      continue;
    }
    if (seenEmails.has(res.emailNormalized)) {
      exclusions.already_sent += 1;
      continue;
    }
    seenEmails.add(res.emailNormalized);
    eligibleIds.push(String(sub._id || ""));
    eligibleEmails.push(res.emailNormalized);
  }

  return {
    totalRecords: subscribers.length,
    eligibleCount: eligibleIds.length,
    exclusions,
    eligibleIds,
    eligibleEmails,
  };
}
