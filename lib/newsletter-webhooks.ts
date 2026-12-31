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

export { resolveNextDeliveryStatus };
