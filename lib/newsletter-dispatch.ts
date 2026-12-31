import crypto from "node:crypto";

/**
 * Pure monotonic delivery state helper shared by dispatch engine & webhooks.
 * Guarantees that late/out-of-order events can NEVER undo a hard bounce or complaint suppression.
 */
const STATUS_PRIORITY: Record<string, number> = {
  pending: 0,
  claiming: 1,
  submitted: 2,
  unknown: 3,
  failed: 3,
  accepted: 4,
  delivered: 5,
  skipped: 6,
  bounced: 7,
  complained: 8,
};

export function resolveNextDeliveryStatus(
  currentStatus: string,
  incomingStatus: string,
): string {
  const cur = String(currentStatus || "pending").toLowerCase();
  const next = String(incomingStatus || "pending").toLowerCase();

  // Complaints and hard bounces are terminal suppressions
  if (cur === "complained") return "complained";
  if (cur === "bounced" && next !== "complained") return "bounced";

  const curRank = STATUS_PRIORITY[cur] ?? 0;
  const nextRank = STATUS_PRIORITY[next] ?? 0;
  return nextRank >= curRank ? next : cur;
}

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface MailBatchResult {
  results: Array<{ id?: string; error?: string }>;
  partialError?: string;
}

export interface MailTransport {
  sendBatch(messages: MailMessage[], opts: { idempotencyKey: string }): Promise<MailBatchResult>;
  sendSingle(message: MailMessage, opts?: { idempotencyKey?: string }): Promise<{ id?: string; error?: string }>;
}

export function buildDeterministicIdempotencyKey(
  campaignId: string,
  attemptKey: string,
): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${campaignId}:${attemptKey}`)
    .digest("hex")
    .slice(0, 32);
  return `csw-nl:${campaignId.slice(-8)}:${hash}`;
}

export function computeDeliverySummaryFromStatuses(
  statuses: Array<{ status: string }>,
): {
  accepted: number;
  delivered: number;
  bounced: number;
  complained: number;
  failed: number;
  unknown: number;
  skipped: number;
  remaining: number;
} {
  const summary = {
    accepted: 0,
    delivered: 0,
    bounced: 0,
    complained: 0,
    failed: 0,
    unknown: 0,
    skipped: 0,
    remaining: 0,
  };
  for (const row of statuses) {
    const s = String(row.status || "pending").toLowerCase();
    if (s === "accepted" || s === "submitted") summary.accepted += 1;
    else if (s === "delivered") summary.delivered += 1;
    else if (s === "bounced") summary.bounced += 1;
    else if (s === "complained") summary.complained += 1;
    else if (s === "failed") summary.failed += 1;
    else if (s === "unknown") summary.unknown += 1;
    else if (s === "skipped") summary.skipped += 1;
    else summary.remaining += 1;
  }
  return summary;
}

export function isRetryableProviderError(message: string): boolean {
  const lower = String(message || "").toLowerCase();
  // Rate limits or transient 5xx can be retried carefully; validation/policy errors must not.
  if (lower.includes("429") || lower.includes("rate limit") || lower.includes("too many requests")) {
    return true;
  }
  if (lower.includes("502") || lower.includes("503") || lower.includes("504") || lower.includes("temporarily unavailable")) {
    return true;
  }
  return false;
}
