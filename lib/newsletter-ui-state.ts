import { evaluateSubscriberEligibility, type SubscriberLike } from "./newsletter-eligibility";

export type NewsletterPromptKind =
  | "none"
  | "legacy_member_previous"
  | "legacy_member_new"
  | "oauth_welcome_card";

export interface AccountNewsletterInput {
  roles?: string[] | null;
  emailVerified?: boolean | null;
  newsletterSignupSource?: string | null;
  newsletterOnboardingVersion?: number | null;
  newsletterPromptPresentedAt?: Date | string | null;
  newsletterPromptDismissedAt?: Date | string | null;
  newsletterPromptDecision?: string | null;
}

export interface ComputedMemberNewsletterState {
  isAdmin: boolean;
  emailVerified: boolean;
  subscribed: boolean;
  status: string;
  exclusionReason: string | null;
  promptKind: NewsletterPromptKind;
  requiresConfirmationLink: boolean;
  decided: boolean;
}

const ADMIN_ROLES = new Set(["ADMIN", "SUPER_ADMIN", "admin", "super_admin"]);

export function isStaffRoleList(roles: unknown): boolean {
  if (!Array.isArray(roles)) return false;
  return roles.some((r) => ADMIN_ROLES.has(String(r)));
}

/**
 * Pure deterministic decision matrix matching the CSwithBS 10-state onboarding spec.
 * Never infers consent from OAuth verification, role, active flag, or signup date.
 */
export function computeMemberNewsletterState(
  user: AccountNewsletterInput,
  subscriber: (SubscriberLike & { suppressionReason?: string | null }) | null | undefined,
): ComputedMemberNewsletterState {
  const isAdmin = isStaffRoleList(user.roles);
  const emailVerified = user.emailVerified === true;
  const requiresConfirmationLink = !emailVerified;
  const onboardingVersion = Number(user.newsletterOnboardingVersion || 0);
  const signupSource = String(user.newsletterSignupSource || "");
  const presented = Boolean(user.newsletterPromptPresentedAt);
  const dismissed = Boolean(user.newsletterPromptDismissedAt);
  const decision = String(user.newsletterPromptDecision || "");

  const eligibility = subscriber
    ? evaluateSubscriberEligibility(subscriber)
    : { eligible: false as const, reason: "pending" as const, emailNormalized: "" };

  const rawStatus = subscriber ? String(subscriber.status || "").toLowerCase() : "none";
  const rawConsent = subscriber ? String(subscriber.consentStatus || "").toLowerCase() : "none";
  const rawReason = subscriber ? String(subscriber.suppressionReason || "") : "";

  const isLegacyUnverifiedRecord =
    Boolean(subscriber) &&
    (rawConsent === "legacy_unverified" || rawReason === "legacy_import_review");

  const isConfirmedEligible = eligibility.eligible;
  const isTerminalExcluded =
    !eligibility.eligible &&
    ["complained", "bounced", "suppressed", "unsubscribed"].includes(eligibility.reason);

  const isGenuinePending =
    Boolean(subscriber) &&
    !isConfirmedEligible &&
    !isTerminalExcluded &&
    !isLegacyUnverifiedRecord &&
    rawStatus === "pending";

  const statusLabel = !subscriber
    ? "none"
    : isConfirmedEligible
      ? "confirmed"
      : isTerminalExcluded
        ? eligibility.reason
        : isLegacyUnverifiedRecord
          ? "legacy_unverified"
          : isGenuinePending
            ? "pending"
            : rawStatus || "none";

  const exclusionReason = !subscriber
    ? null
    : isConfirmedEligible
      ? null
      : eligibility.reason;

  // Never show public popup or onboarding card if:
  // - Staff/admin (offered personal preference in dashboard & profile instead)
  // - Already confirmed & eligible
  // - Terminal excluded (bounced, complained, suppressed, unsubscribed)
  // - Genuine pending confirmation request (show status + resend in profile)
  // - Already presented, dismissed, or decided on any device
  // - New email/password signup (only got the unchecked signup checkbox)
  const decided =
    isAdmin ||
    isConfirmedEligible ||
    isTerminalExcluded ||
    isGenuinePending ||
    presented ||
    dismissed ||
    decision === "presented" ||
    decision === "dismissed" ||
    decision === "no_thanks" ||
    decision === "subscribed" ||
    decision === "confirmation_requested" ||
    (onboardingVersion >= 1 && signupSource === "credentials");

  let promptKind: NewsletterPromptKind = "none";
  if (!decided) {
    if (
      onboardingVersion >= 1 &&
      (signupSource === "google" || signupSource === "github")
    ) {
      promptKind = "oauth_welcome_card";
    } else if (isLegacyUnverifiedRecord) {
      promptKind = "legacy_member_previous";
    } else {
      promptKind = "legacy_member_new";
    }
  }

  return {
    isAdmin,
    emailVerified,
    subscribed: isConfirmedEligible,
    status: statusLabel,
    exclusionReason,
    promptKind,
    requiresConfirmationLink,
    decided,
  };
}
