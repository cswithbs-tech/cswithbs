import crypto from "node:crypto";
import { resolveNextDeliveryStatus } from "./newsletter-dispatch";

export interface VerifiedWebhookPayload {
  eventId: string;
  type: string;
  createdAt: Date;
  providerMessageId: string;
  bounceType?: "hard" | "soft" | "";
  recipientEmail?: string;
}

/**
 * Verifies a Svix-signed Resend webhook raw payload using timing-safe HMAC-SHA256.
 * Works identically in production and unit tests (zero external network calls).
 */
export function verifyResendWebhookSignature(params: {
  rawBody: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  webhookSecret: string;
  toleranceSeconds?: number;
}): { ok: true } | { ok: false; error: string } {
  const { rawBody, svixId, svixTimestamp, svixSignature, webhookSecret } = params;
  const tolerance = params.toleranceSeconds ?? 300; // 5 min replay window

  if (!webhookSecret || !svixId || !svixTimestamp || !svixSignature) {
    return { ok: false, error: "Missing webhook signature headers or secret." };
  }

  const tsNum = Number.parseInt(svixTimestamp, 10);
  if (!Number.isFinite(tsNum)) {
    return { ok: false, error: "Invalid webhook timestamp." };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > tolerance) {
    return { ok: false, error: "Webhook timestamp outside allowed tolerance." };
  }

  const secretRaw = webhookSecret.startsWith("whsec_")
    ? webhookSecret.slice(6)
    : webhookSecret;
  let secretBytes: Buffer;
  try {
    secretBytes = Buffer.from(secretRaw, "base64");
  } catch {
    return { ok: false, error: "Invalid webhook secret format." };
  }

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expectedSig = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");
  const expectedBuf = Buffer.from(expectedSig, "utf8");

  const candidates = svixSignature
    .split(" ")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("v1,"))
    .map((part) => part.slice(3));

  const matched = candidates.some((sig) => {
    const sigBuf = Buffer.from(sig, "utf8");
    return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
  });

  if (!matched) {
    return { ok: false, error: "Invalid webhook signature." };
  }

  return { ok: true };
}

export function mapResendEventToDeliveryOutcome(eventType: string, data: Record<string, unknown>): {
  deliveryStatus: string | null;
  suppressSubscriber: "hard_bounce" | "complaint" | null;
  bounceType: "" | "soft" | "hard";
} {
  const t = String(eventType || "").toLowerCase();
  if (t === "email.sent") {
    return { deliveryStatus: "accepted", suppressSubscriber: null, bounceType: "" };
  }
  if (t === "email.delivered") {
    return { deliveryStatus: "delivered", suppressSubscriber: null, bounceType: "" };
  }
  if (t === "email.complained") {
    return { deliveryStatus: "complained", suppressSubscriber: "complaint", bounceType: "" };
  }
  if (t === "email.bounced") {
    const bounceObj = (data.bounce as Record<string, unknown> | undefined) || {};
    const bounceTypeRaw = String(bounceObj.type || data.bounce_type || "permanent").toLowerCase();
    const isSoft = bounceTypeRaw.includes("transient") || bounceTypeRaw.includes("soft");
    if (isSoft) {
      return { deliveryStatus: "failed", suppressSubscriber: null, bounceType: "soft" };
    }
    return { deliveryStatus: "bounced", suppressSubscriber: "hard_bounce", bounceType: "hard" };
  }
  if (t === "email.delivery_delayed") {
    return { deliveryStatus: null, suppressSubscriber: null, bounceType: "" };
  }
  return { deliveryStatus: null, suppressSubscriber: null, bounceType: "" };
}

export function shouldSuppressFromEvent(
  currentSubStatus: string,
  suppressType: "hard_bounce" | "complaint" | null,
): { update: boolean; nextStatus: string; reason: string } {
  if (!suppressType) return { update: false, nextStatus: currentSubStatus, reason: "" };
  const cur = String(currentSubStatus || "").toLowerCase();
  if (cur === "complained") {
    return { update: false, nextStatus: "complained", reason: "complaint" };
  }
  if (suppressType === "complaint") {
    return { update: true, nextStatus: "complained", reason: "complaint" };
  }
  if (cur === "bounced") {
    return { update: false, nextStatus: "bounced", reason: "hard_bounce" };
  }
  return { update: true, nextStatus: "bounced", reason: "hard_bounce" };
}

export interface WebhookEventRecord {
  _id: string;
  provider: string;
  eventId: string;
  eventType: string;
  providerMessageId: string;
  eventTimestamp: Date | null;
  processingState: "pending" | "processing" | "processed" | "unmatched" | "failed";
  claimOwner: string;
  claimExpiresAt: Date | null;
  attemptCount: number;
  lastError: string;
  mappedOutcome: string;
  suppressType: "" | "hard_bounce" | "complaint";
  bounceType: "" | "soft" | "hard";
  processedAt: Date | null;
}

export interface WebhookProcessingStore {
  upsertReceipt(event: {
    provider: string;
    eventId: string;
    eventType: string;
    providerMessageId: string;
    eventTimestamp: Date;
    mappedOutcome: string;
    suppressType: "" | "hard_bounce" | "complaint";
    bounceType: "" | "soft" | "hard";
  }): Promise<WebhookEventRecord>;
  claimEvent(
    provider: string,
    eventId: string,
    claimOwner: string,
    now: Date,
    leaseMs: number,
  ): Promise<{ claimed: true; event: WebhookEventRecord } | { claimed: false; state: WebhookEventRecord["processingState"] }>;
  markEventState(
    provider: string,
    eventId: string,
    claimOwner: string,
    state: "processed" | "unmatched" | "failed",
    patch?: { outcome?: string; lastError?: string; processedAt?: Date | null },
  ): Promise<boolean>;
  applySubscriberSuppression(params: {
    emails: string[];
    suppressType: "hard_bounce" | "complaint";
    bounceType: "" | "soft" | "hard";
    eventType: string;
    now: Date;
  }): Promise<void>;
  findAndUpdateDeliveryByMessageId(params: {
    providerMessageId: string;
    incomingStatus: string;
    now: Date;
  }): Promise<{ matched: true; campaignId: string; emailNormalized: string } | { matched: false }>;
  reconcileCampaign(campaignId: string): Promise<void>;
}

export const WEBHOOK_CLAIM_LEASE_MS = 2 * 60 * 1000;

/**
 * Durable, crash-recoverable webhook processor.
 * - Separates receipt from successful processing.
 * - Claims with an owner-specific recoverable lease.
 * - Only acknowledges duplicate as complete when `processingState === "processed"`.
 * - Suppresses hard bounces / complaints even if the campaign delivery link arrives later.
 * - Preserves unmatched early events for bounded reconciliation when `providerMessageId` is saved.
 */
export async function processWebhookEventWithStore(params: {
  store: WebhookProcessingStore;
  eventId: string;
  eventType: string;
  providerMessageId: string;
  eventTimestamp: Date;
  data: Record<string, unknown>;
  now?: Date;
  claimOwner?: string;
}): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  const now = params.now || new Date();
  const claimOwner = params.claimOwner || crypto.randomUUID();
  const mapped = mapResendEventToDeliveryOutcome(params.eventType, params.data);

  await params.store.upsertReceipt({
    provider: "resend",
    eventId: params.eventId,
    eventType: params.eventType,
    providerMessageId: params.providerMessageId,
    eventTimestamp: params.eventTimestamp,
    mappedOutcome: mapped.deliveryStatus || "",
    suppressType: mapped.suppressSubscriber || "",
    bounceType: mapped.bounceType,
  });

  const claim = await params.store.claimEvent(
    "resend",
    params.eventId,
    claimOwner,
    now,
    WEBHOOK_CLAIM_LEASE_MS,
  );
  if (!claim.claimed) {
    if (claim.state === "processed") {
      return { statusCode: 200, body: { ok: true, duplicate: true, state: "processed" } };
    }
    if (claim.state === "processing") {
      return {
        statusCode: 409,
        body: { ok: false, retryable: true, state: "processing" },
      };
    }
    return { statusCode: 200, body: { ok: true, state: claim.state } };
  }

  try {
    const rawTo = Array.isArray(params.data.to)
      ? (params.data.to as unknown[])
          .map((e) => (typeof e === "string" ? e.trim().toLowerCase() : ""))
          .filter(Boolean)
      : typeof params.data.to === "string"
        ? [params.data.to.trim().toLowerCase()].filter(Boolean)
        : [];

    // Apply hard-bounce / complaint suppression immediately when recipient address is known
    if (mapped.suppressSubscriber && rawTo.length > 0) {
      await params.store.applySubscriberSuppression({
        emails: rawTo,
        suppressType: mapped.suppressSubscriber,
        bounceType: mapped.bounceType,
        eventType: params.eventType,
        now,
      });
    }

    if (!mapped.deliveryStatus) {
      await params.store.markEventState("resend", params.eventId, claimOwner, "processed", {
        outcome: "ignored",
        processedAt: now,
      });
      return {
        statusCode: 200,
        body: { ok: true, processed: true, outcome: "ignored" },
      };
    }

    if (!params.providerMessageId) {
      await params.store.markEventState("resend", params.eventId, claimOwner, "processed", {
        outcome: mapped.deliveryStatus,
        processedAt: now,
      });
      return {
        statusCode: 200,
        body: { ok: true, processed: true, outcome: mapped.deliveryStatus },
      };
    }

    const match = await params.store.findAndUpdateDeliveryByMessageId({
      providerMessageId: params.providerMessageId,
      incomingStatus: mapped.deliveryStatus,
      now,
    });

    if (!match.matched) {
      // Early event arrived before `providerMessageId` was saved on the delivery row.
      // Persist as `unmatched`, then IMMEDIATELY recheck in case the dispatcher saved
      // `providerMessageId` and checked for unmatched events right before our commit.
      await params.store.markEventState("resend", params.eventId, claimOwner, "unmatched", {
        outcome: "unmatched_pending_delivery",
      });

      const recheckMatch = await params.store.findAndUpdateDeliveryByMessageId({
        providerMessageId: params.providerMessageId,
        incomingStatus: mapped.deliveryStatus,
        now,
      });
      if (!recheckMatch.matched) {
        return {
          statusCode: 200,
          body: { ok: true, state: "unmatched", outcome: mapped.deliveryStatus },
        };
      }

      // Row appeared during the race window! Re-claim and finish durably without external redelivery.
      const reClaimOwner = `${claimOwner}_recheck`;
      const reClaim = await params.store.claimEvent(
        "resend",
        params.eventId,
        reClaimOwner,
        now,
        WEBHOOK_CLAIM_LEASE_MS,
      );
      if (!reClaim.claimed) {
        return {
          statusCode: 200,
          body: { ok: true, state: reClaim.state, outcome: mapped.deliveryStatus },
        };
      }
      if (mapped.suppressSubscriber && rawTo.length === 0 && recheckMatch.emailNormalized) {
        await params.store.applySubscriberSuppression({
          emails: [recheckMatch.emailNormalized],
          suppressType: mapped.suppressSubscriber,
          bounceType: mapped.bounceType,
          eventType: params.eventType,
          now,
        });
      }
      await params.store.reconcileCampaign(recheckMatch.campaignId);
      await params.store.markEventState("resend", params.eventId, reClaimOwner, "processed", {
        outcome: mapped.deliveryStatus,
        processedAt: now,
      });
      return {
        statusCode: 200,
        body: { ok: true, processed: true, recoveredRace: true, outcome: mapped.deliveryStatus },
      };
    }

    // If payload omitted `to`, still suppress the matched delivery's normalized address
    if (mapped.suppressSubscriber && rawTo.length === 0 && match.emailNormalized) {
      await params.store.applySubscriberSuppression({
        emails: [match.emailNormalized],
        suppressType: mapped.suppressSubscriber,
        bounceType: mapped.bounceType,
        eventType: params.eventType,
        now,
      });
    }

    await params.store.reconcileCampaign(match.campaignId);
    await params.store.markEventState("resend", params.eventId, claimOwner, "processed", {
      outcome: mapped.deliveryStatus,
      processedAt: now,
    });

    return {
      statusCode: 200,
      body: { ok: true, processed: true, outcome: mapped.deliveryStatus },
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Webhook processing failure";
    await params.store.markEventState("resend", params.eventId, claimOwner, "failed", {
      lastError: errMsg.slice(0, 240),
    });
    return {
      statusCode: 500,
      body: { ok: false, retryable: true, error: "Temporary webhook processing error." },
    };
  }
}

export { resolveNextDeliveryStatus };
