import Subscriber from "@/models/Subscriber";
import { resend, SENDER_NEWSLETTER, wrapInEmailTemplate } from "@/lib/email";
import {
  DEFAULT_SUBSCRIBER_TOPICS,
  isPreviewDeployment,
  normalizeEmail,
  sanitizeTopics,
} from "@/lib/newsletter-config";
import { buildConfirmUrl, createConfirmationToken } from "@/lib/newsletter-tokens";

export type ConfirmationDeliveryReason =
  | "sent"
  | "disabled"
  | "preview"
  | "no_provider"
  | "provider_error"
  | "already_confirmed"
  | "blocked_suppression"
  | "unsubscribed_requires_explicit";

export interface ConfirmationSendResult {
  requested: boolean;
  sent: boolean;
  reason: ConfirmationDeliveryReason;
  pending: boolean;
}

export interface ConfirmationEmailTransport {
  sendConfirmation(params: {
    to: string;
    subject: string;
    html: string;
    text: string;
  }): Promise<{ ok: boolean; error?: string }>;
}

const HARD_SUPPRESSED_STATUSES = new Set(["bounced", "complained", "suppressed"]);

/**
 * Returns true if the suppression reason is ONLY the obsolete migration marker
 * that may be safely cleared upon fresh valid consent (never complaints, bounces,
 * admin suppression, or opt-outs).
 */
export function isObsoleteLegacyReviewMarker(reason: unknown): boolean {
  return String(reason || "").trim() === "legacy_import_review";
}

function defaultResendConfirmationTransport(): ConfirmationEmailTransport | null {
  if (!resend) return null;
  return {
    async sendConfirmation({ to, subject, html, text }) {
      const { error } = await resend!.emails.send({
        from: SENDER_NEWSLETTER,
        to,
        subject,
        html,
        text,
      });
      if (error) return { ok: false, error: error.message || "provider_error" };
      return { ok: true };
    },
  };
}

/**
 * Sends a single double opt-in confirmation link via configured transport.
 * Respects preview deployment blocks and `NEWSLETTER_CONFIRM_EMAIL_ENABLED=false`.
 * Never logs raw email addresses, tokens, or provider payloads.
 */
export async function dispatchConfirmationEmail(
  toEmail: string,
  rawToken: string,
  transportOverride?: ConfirmationEmailTransport | null,
): Promise<{ sent: boolean; reason: ConfirmationDeliveryReason }> {
  if (isPreviewDeployment()) {
    return { sent: false, reason: "preview" };
  }
  if (process.env.NEWSLETTER_CONFIRM_EMAIL_ENABLED === "false") {
    return { sent: false, reason: "disabled" };
  }

  const transport =
    transportOverride !== undefined
      ? transportOverride
      : defaultResendConfirmationTransport();
  if (!transport) {
    return { sent: false, reason: "no_provider" };
  }

  try {
    const confirmUrl = buildConfirmUrl(rawToken);
    const html = wrapInEmailTemplate({
      title: "Confirm your CSwithBS newsletter subscription",
      preheader: "One quick click to confirm your email address.",
      contentHtml: `
        <p>You requested to receive CSwithBS newsletter updates.</p>
        <p>Please confirm your email address by clicking the button below. This link expires in 48 hours and can only be used once.</p>
        <p style="text-align:center;margin:24px 0;">
          <a href="${confirmUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#0284c7;color:#ffffff;font-weight:600;padding:12px 26px;border-radius:8px;text-decoration:none;">Confirm Subscription</a>
        </p>
        <p style="font-size:13px;color:#64748b;">If you did not request this, you can safely ignore this email — you will not be subscribed.</p>
      `,
      showUnsubscribe: false,
      isNewsletter: false,
    });
    const text = [
      "Confirm your CSwithBS newsletter subscription",
      "",
      "You requested to receive CSwithBS newsletter updates.",
      "Open the link below to confirm (expires in 48 hours, single-use):",
      confirmUrl,
      "",
      "If you did not request this, you can safely ignore this email — you will not be subscribed.",
    ].join("\n");

    const res = await transport.sendConfirmation({
      to: toEmail,
      subject: "Confirm your CSwithBS newsletter subscription",
      html,
      text,
    });

    if (!res.ok) {
      return { sent: false, reason: "provider_error" };
    }
    return { sent: true, reason: "sent" };
  } catch {
    console.error("Confirmation email dispatch failed");
    return { sent: false, reason: "provider_error" };
  }
}

/**
 * Shared server-only confirmation request service used by:
 * - public subscribe form (`/api/subscribe`)
 * - email/password registration (`/api/register`)
 * - authenticated member opt-in / unverified ownership (`/api/newsletter/opt-in`)
 * - user-triggered preference resend (`/api/newsletter/preferences` or `/api/newsletter/opt-in`)
 *
 * Stores ONLY a SHA-256 token hash and expiry. Replaces any previous hash so
 * obsolete links are immediately invalidated on resend.
 * NEVER clears bounces, complaints, or admin suppressions.
 */
export async function requestNewsletterConfirmation(params: {
  email: string;
  source: string;
  consentSource: string;
  evidenceTag: string;
  topics?: string[];
  allowResubscribeFromUnsubscribed?: boolean;
  transport?: ConfirmationEmailTransport | null;
  now?: Date;
}): Promise<ConfirmationSendResult> {
  const cleanEmail = normalizeEmail(params.email);
  const now = params.now || new Date();
  const safeTopics = sanitizeTopics(params.topics);
  const topics =
    safeTopics.length > 0 ? safeTopics : [...DEFAULT_SUBSCRIBER_TOPICS];

  const existing = await Subscriber.findOne({ email: cleanEmail });

  if (existing) {
    const curStatus = String(existing.status || "").toLowerCase();
    const curConsent = String(existing.consentStatus || "").toLowerCase();
    const curReason = String(existing.suppressionReason || "");

    // Never override hard bounces, complaints, or administrative suppression
    if (
      HARD_SUPPRESSED_STATUSES.has(curStatus) ||
      curReason === "complaint" ||
      curReason === "hard_bounce" ||
      curReason === "admin_suppressed" ||
      existing.bounceType === "hard"
    ) {
      return {
        requested: false,
        sent: false,
        reason: "blocked_suppression",
        pending: false,
      };
    }

    // Never downgrade already-confirmed active subscriber with valid consent
    if (
      curStatus === "confirmed" &&
      existing.active === true &&
      (curConsent === "double_opt_in" || curConsent === "explicit") &&
      !isObsoleteLegacyReviewMarker(curReason)
    ) {
      return {
        requested: false,
        sent: false,
        reason: "already_confirmed",
        pending: false,
      };
    }

    // Public subscribe/signup must NOT silently reactivate unsubscribed records
    if (curStatus === "unsubscribed" && !params.allowResubscribeFromUnsubscribed) {
      return {
        requested: false,
        sent: false,
        reason: "unsubscribed_requires_explicit",
        pending: false,
      };
    }

    // Atomic guarded renewal (prevents overwriting an overlapping unsubscribe or suppression write!)
    const { rawToken, tokenHash, expiresAt } = createConfirmationToken();
    const nextTopics =
      Array.isArray(params.topics) && safeTopics.length > 0
        ? safeTopics
        : Array.isArray(existing.topics) && existing.topics.length > 0
          ? existing.topics
          : topics;

    const disallowedStatuses = params.allowResubscribeFromUnsubscribed
      ? ["bounced", "complained", "suppressed", "confirmed"]
      : ["bounced", "complained", "suppressed", "confirmed", "unsubscribed"];

    const renewed = await Subscriber.findOneAndUpdate(
      {
        _id: existing._id,
        status: { $nin: disallowedStatuses },
        suppressionReason: { $nin: ["complaint", "hard_bounce", "admin_suppressed"] },
        bounceType: { $ne: "hard" },
        ...(params.allowResubscribeFromUnsubscribed
          ? {}
          : {
              $or: [
                { status: "pending" },
                { consentStatus: "legacy_unverified" },
                { suppressionReason: "legacy_import_review" },
              ],
            }),
      },
      {
        $set: {
          status: "pending",
          active: false,
          topics: nextTopics,
          consentRequestedAt: now,
          consentSource: params.consentSource,
          consentEvidence: `${params.evidenceTag}@${now.toISOString()}`,
          confirmTokenHash: tokenHash,
          confirmTokenExpiresAt: expiresAt,
        },
      },
      { returnDocument: "after" },
    ).lean();

    if (!renewed) {
      // Concurrent state transition occurred (opt-out, suppression, or confirmation) — preserve it!
      const fresh = await Subscriber.findById(existing._id)
        .select("status active consentStatus suppressionReason bounceType")
        .lean();
      const freshStatus = String((fresh as { status?: string } | null)?.status || "").toLowerCase();
      if (freshStatus === "confirmed") {
        return {
          requested: false,
          sent: false,
          reason: "already_confirmed",
          pending: false,
        };
      }
      if (freshStatus === "unsubscribed") {
        return {
          requested: false,
          sent: false,
          reason: "unsubscribed_requires_explicit",
          pending: false,
        };
      }
      return {
        requested: false,
        sent: false,
        reason: "blocked_suppression",
        pending: false,
      };
    }

    const delivery = await dispatchConfirmationEmail(
      cleanEmail,
      rawToken,
      params.transport,
    );
    return {
      requested: true,
      sent: delivery.sent,
      reason: delivery.reason,
      pending: true,
    };
  }

  const { rawToken, tokenHash, expiresAt } = createConfirmationToken();
  await Subscriber.create({
    email: cleanEmail,
    source: params.source,
    active: false,
    status: "pending",
    topics,
    consentStatus: "none",
    consentSource: params.consentSource,
    consentEvidence: `${params.evidenceTag}@${now.toISOString()}`,
    consentRequestedAt: now,
    confirmTokenHash: tokenHash,
    confirmTokenExpiresAt: expiresAt,
    tokenVersion: 1,
  });

  const delivery = await dispatchConfirmationEmail(
    cleanEmail,
    rawToken,
    params.transport,
  );
  return {
    requested: true,
    sent: delivery.sent,
    reason: delivery.reason,
    pending: true,
  };
}

/**
 * Builds the MongoDB `$set` update for fresh valid consent, safely clearing
 * ONLY the obsolete `legacy_import_review` marker while preserving all real
 * suppressions (complaints, hard bounces, admin suppression, opt-outs).
 */
export function buildSafeConsentRepairSet(
  existingSuppressionReason: unknown,
): { suppressionReason?: string } {
  return isObsoleteLegacyReviewMarker(existingSuppressionReason)
    ? { suppressionReason: "" }
    : {};
}
