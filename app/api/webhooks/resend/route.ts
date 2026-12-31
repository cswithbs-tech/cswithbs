import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import EmailWebhookEvent from "@/models/EmailWebhookEvent";
import NewsletterDelivery from "@/models/NewsletterDelivery";
import Subscriber from "@/models/Subscriber";
import {
  mapResendEventToDeliveryOutcome,
  resolveNextDeliveryStatus,
  shouldSuppressFromEvent,
  verifyResendWebhookSignature,
} from "@/lib/newsletter-webhooks";
import { reconcileCampaignState } from "@/lib/newsletter-service";
import { normalizeEmail } from "@/lib/newsletter-config";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET?.trim() || "";
  if (!webhookSecret) {
    return NextResponse.json(
      { error: "Webhook endpoint is not configured (RESEND_WEBHOOK_SECRET missing)." },
      { status: 503 },
    );
  }

  const rawBody = await req.text();
  const svixId = req.headers.get("svix-id");
  const svixTimestamp = req.headers.get("svix-timestamp");
  const svixSignature = req.headers.get("svix-signature");

  const sigCheck = verifyResendWebhookSignature({
    rawBody,
    svixId,
    svixTimestamp,
    svixSignature,
    webhookSecret,
  });

  if (!sigCheck.ok) {
    return NextResponse.json({ error: sigCheck.error }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const eventId = String(svixId || payload.id || "").trim();
  const eventType = String(payload.type || "").trim();
  const data = (payload.data as Record<string, unknown> | undefined) || {};
  const providerMessageId = String(data.email_id || data.id || "").trim();
  const eventDate = payload.created_at ? new Date(String(payload.created_at)) : new Date();
  const now = new Date();

  if (!eventId || !eventType) {
    return NextResponse.json({ error: "Missing event id or type." }, { status: 400 });
  }

  await dbConnect();

  // Deduplicate event IDs atomically
  try {
    await EmailWebhookEvent.create({
      provider: "resend",
      eventId,
      eventType,
      providerMessageId,
      eventTimestamp: Number.isNaN(eventDate.getTime()) ? now : eventDate,
      processedAt: now,
      outcome: "received",
    });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      return NextResponse.json({ ok: true, duplicate: true }, { status: 200 });
    }
    throw err;
  }

  const mapped = mapResendEventToDeliveryOutcome(eventType, data);
  let campaignIdToReconcile = "";

  // Reconcile delivery ledger monotonically by providerMessageId
  if (providerMessageId && mapped.deliveryStatus) {
    const delivery = await NewsletterDelivery.findOne({ providerMessageId });
    if (delivery) {
      const nextStatus = resolveNextDeliveryStatus(
        delivery.status,
        mapped.deliveryStatus,
      );
      if (nextStatus !== delivery.status) {
        delivery.status = nextStatus;
        if (nextStatus === "accepted" && !delivery.acceptedAt) delivery.acceptedAt = now;
        if (nextStatus === "delivered" && !delivery.deliveredAt) delivery.deliveredAt = now;
        if (nextStatus === "bounced" && !delivery.bouncedAt) delivery.bouncedAt = now;
        if (nextStatus === "complained" && !delivery.complainedAt) delivery.complainedAt = now;
        if (nextStatus === "failed" && !delivery.failedAt) delivery.failedAt = now;
      }
      delivery.lastEventAt = now;
      await delivery.save();
      campaignIdToReconcile = String(delivery.campaignId);
    }
  }

  // Immediately persist hard-bounce and complaint suppressions on Subscriber
  if (mapped.suppressSubscriber) {
    const toList = Array.isArray(data.to)
      ? (data.to as string[]).map((e) => normalizeEmail(e)).filter(Boolean)
      : typeof data.to === "string"
        ? [normalizeEmail(data.to)]
        : [];

    if (toList.length === 0 && providerMessageId) {
      const del = await NewsletterDelivery.findOne({ providerMessageId })
        .select("emailNormalized")
        .lean();
      if (del && (del as { emailNormalized?: string }).emailNormalized) {
        toList.push(normalizeEmail((del as { emailNormalized: string }).emailNormalized));
      }
    }

    for (const addr of toList) {
      const sub = await Subscriber.findOne({ email: addr });
      if (!sub) continue;
      const decision = shouldSuppressFromEvent(sub.status, mapped.suppressSubscriber);
      if (decision.update) {
        sub.status = decision.nextStatus;
        sub.active = false;
        sub.suppressedAt = now;
        sub.suppressionReason = decision.reason;
        if (mapped.bounceType === "hard") sub.bounceType = "hard";
        sub.confirmTokenHash = null;
        sub.confirmTokenExpiresAt = null;
      }
      sub.lastProviderEventAt = now;
      sub.lastProviderEventType = eventType;
      await sub.save();
    }
  }

  if (campaignIdToReconcile) {
    await reconcileCampaignState(campaignIdToReconcile);
  }

  await EmailWebhookEvent.updateOne(
    { provider: "resend", eventId },
    { $set: { outcome: mapped.deliveryStatus || "ignored" } },
  );

  return NextResponse.json({
    ok: true,
    processed: true,
    eventType,
    outcome: mapped.deliveryStatus || "ignored",
  });
}
