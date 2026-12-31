import crypto from "node:crypto";
import { sanitizeTopics } from "./newsletter-config";
import { sanitizeNewsletterHtml } from "./newsletter-render";

export const LOCKED_CAMPAIGN_STATUSES = new Set([
  "sending",
  "partially_sent",
  "sent",
  "completed",
  "archived",
]);

export const DELETABLE_CAMPAIGN_STATUSES = new Set(["draft"]);

export interface DraftInput {
  subject: string;
  preheader?: string;
  content: string;
  plainText?: string;
  templateId?: string;
  bannerUrl?: string;
  bannerAlt?: string;
  audienceMode?: "all_confirmed" | "topic_segment";
  targetTopics?: string[];
}

export function normalizeBannerUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

/**
 * Pure reusable sanitizer for draft creation/editing.
 * Can be reused by future integrations without touching dispatch logic.
 */
export function prepareNewsletterDraftFields(input: DraftInput): {
  subject: string;
  preheader: string;
  content: string;
  plainText: string;
  templateId: string;
  bannerUrl: string;
  bannerAlt: string;
  audienceMode: "all_confirmed" | "topic_segment";
  targetTopics: string[];
} {
  const subject = String(input.subject || "").trim().slice(0, 180);
  if (!subject) {
    throw new Error("Subject is required.");
  }

  const preheader = String(input.preheader || "").trim().slice(0, 200);
  const content = sanitizeNewsletterHtml(String(input.content || ""));
  const plainText = String(input.plainText || "").trim().slice(0, 50_000);
  const templateId = String(input.templateId || "").trim().slice(0, 80);
  const bannerUrl = normalizeBannerUrl(input.bannerUrl);
  const bannerAlt = String(input.bannerAlt || "").trim().slice(0, 160);
  const audienceMode =
    input.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed";
  const targetTopics =
    audienceMode === "topic_segment" ? sanitizeTopics(input.targetTopics) : [];

  return {
    subject,
    preheader,
    content,
    plainText,
    templateId,
    bannerUrl,
    bannerAlt,
    audienceMode,
    targetTopics,
  };
}

export function generateApprovalNonce(): string {
  return crypto.randomBytes(16).toString("base64url");
}

export function canEditCampaign(status: string): boolean {
  return !LOCKED_CAMPAIGN_STATUSES.has(String(status || "").toLowerCase());
}

export function canDeleteCampaign(status: string): boolean {
  return DELETABLE_CAMPAIGN_STATUSES.has(String(status || "").toLowerCase());
}

/**
 * Builds clean duplicate fields with zero recipients, zero approval, and zero delivery history.
 */
export function buildDuplicateDraftPayload(source: {
  _id?: { toString(): string } | string;
  subject?: string;
  preheader?: string;
  content?: string;
  plainText?: string;
  templateId?: string;
  bannerUrl?: string;
  bannerAlt?: string;
  audienceMode?: string;
  targetTopics?: string[];
}) {
  const baseSubject = String(source.subject || "Untitled Newsletter").trim();
  const nextSubject = baseSubject.startsWith("[Copy] ")
    ? baseSubject.slice(0, 180)
    : `[Copy] ${baseSubject}`.slice(0, 180);

  return {
    subject: nextSubject,
    preheader: String(source.preheader || ""),
    content: String(source.content || ""),
    plainText: String(source.plainText || ""),
    templateId: String(source.templateId || ""),
    bannerUrl: String(source.bannerUrl || ""),
    bannerAlt: String(source.bannerAlt || ""),
    audienceMode:
      source.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed",
    targetTopics: Array.isArray(source.targetTopics) ? [...source.targetTopics] : [],
    status: "draft" as const,
    revision: 1,
    frozenRecipientIds: [],
    approvedAt: null,
    approvedBy: "",
    approvedRevision: null,
    approvedEligibleCount: 0,
    approvalNonce: "",
    pauseReason: "",
    sendingLockedAt: null,
    sendingLockOwner: "",
    lastOperationId: "",
    duplicatedFromId: source._id || null,
    archivedAt: null,
    recipientCount: 0,
    sentRecipients: [],
    deliverySummary: {
      accepted: 0,
      delivered: 0,
      bounced: 0,
      complained: 0,
      failed: 0,
      unknown: 0,
      skipped: 0,
      remaining: 0,
    },
  };
}
