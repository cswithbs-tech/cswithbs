import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import EmailWebhookEvent from "@/models/EmailWebhookEvent";
import NewsletterDelivery from "@/models/NewsletterDelivery";
import Subscriber from "@/models/Subscriber";
import {
  processWebhookEventWithStore,
  resolveNextDeliveryStatus,
  shouldSuppressFromEvent,
  verifyResendWebhookSignature,
  type WebhookEventRecord,
  type WebhookProcessingStore,
} from "@/lib/newsletter-webhooks";
import { reconcileCampaignState } from "@/lib/newsletter-service";
import { normalizeEmail } from "@/lib/newsletter-config";

export const dynamic = "force-dynamic";

function toEventRecord(doc: Record<string, unknown>): WebhookEventRecord {
  return {
    _id: String(doc._id),
    provider: String(doc.provider || "resend"),
    eventId: String(doc.eventId || ""),
    eventType: String(doc.eventType || ""),
    providerMessageId: String(doc.providerMessageId || ""),
    eventTimestamp: (doc.eventTimestamp as Date | null) || null,
    processingState: (doc.processingState as WebhookEventRecord["processingState"]) || "pending",
    claimOwner: String(doc.claimOwner || ""),
    claimExpiresAt: (doc.claimExpiresAt as Date | null) || null,
    attemptCount: Number(doc.attemptCount || 0),
    lastError: String(doc.lastError || ""),
    mappedOutcome: String(doc.mappedOutcome || ""),
    suppressType: (doc.suppressType as WebhookEventRecord["suppressType"]) || "",
    bounceType: (doc.bounceType as WebhookEventRecord["bounceType"]) || "",
    processedAt: (doc.processedAt as Date | null) || null,
  };
}

function createMongooseWebhookStore(): WebhookProcessingStore {
  return {
    async upsertReceipt(ev) {
      const doc = await EmailWebhookEvent.findOneAndUpdate(
        { provider: ev.provider, eventId: ev.eventId },
        {
          $setOnInsert: {
            provider: ev.provider,
            eventId: ev.eventId,
            eventType: ev.eventType,
            providerMessageId: ev.providerMessageId,
            eventTimestamp: ev.eventTimestamp,
            mappedOutcome: ev.mappedOutcome,
            suppressType: ev.suppressType,
            bounceType: ev.bounceType,
            processingState: "pending",
            attemptCount: 0,
          },
        },
        { upsert: true, returnDocument: "after" },
      ).lean();
      return toEventRecord(doc as Record<string, unknown>);
    },

    async claimEvent(provider, eventId, claimOwner, now, leaseMs) {
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const claimed = await EmailWebhookEvent.findOneAndUpdate(
        {
          provider,
          eventId,
          $or: [
            { processingState: { $in: ["pending", "failed", "unmatched"] } },
            { processingState: "processing", claimExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            processingState: "processing",
            claimOwner,
            claimExpiresAt: leaseUntil,
            lastError: "",
          },
          $inc: { attemptCount: 1 },
        },
        { returnDocument: "after" },
      ).lean();

      if (claimed) {
        return { claimed: true, event: toEventRecord(claimed as Record<string, unknown>) };
      }
      const existing = await EmailWebhookEvent.findOne({ provider, eventId })
        .select("processingState")
        .lean();
      const state = ((existing as { processingState?: string } | null)?.processingState ||
        "processed") as WebhookEventRecord["processingState"];
      return { claimed: false, state };
    },

    async markEventState(provider, eventId, claimOwner, state, patch) {
      const res = await EmailWebhookEvent.updateOne(
        { provider, eventId, claimOwner },
        {
          $set: {
            processingState: state,
            claimOwner: "",
            claimExpiresAt: null,
            ...(patch?.outcome !== undefined ? { outcome: patch.outcome } : {}),
            ...(patch?.lastError !== undefined ? { lastError: patch.lastError } : {}),
            ...(patch?.processedAt !== undefined ? { processedAt: patch.processedAt } : {}),
          },
        },
      );
      return res.modifiedCount > 0;
    },

    async applySubscriberSuppression({ emails, suppressType, bounceType, eventType, now }) {
      for (const addr of emails) {
        const clean = normalizeEmail(addr);
        if (!clean) continue;
        // Atomic monotonic update: complaints beat hard bounces, neither ever reverts to active
        if (suppressType === "complaint") {
          await Subscriber.updateOne(
            { email: clean },
            {
              $set: {
                status: "complained",
                active: false,
                suppressedAt: now,
                suppressionReason: "complaint",
                confirmTokenHash: null,
                confirmTokenExpiresAt: null,
                lastProviderEventAt: now,
                lastProviderEventType: eventType,
              },
            },
          );
        } else {
          const cur = await Subscriber.findOne({ email: clean }).select("status").lean();
          if (!cur) continue;
          const decision = shouldSuppressFromEvent(
            String((cur as { status?: string }).status || ""),
            suppressType,
          );
          if (decision.update) {
            await Subscriber.updateOne(
              { email: clean, status: { $ne: "complained" } },
              {
                $set: {
                  status: decision.nextStatus,
                  active: false,
                  suppressedAt: now,
                  suppressionReason: decision.reason,
                  ...(bounceType === "hard" ? { bounceType: "hard" } : {}),
                  confirmTokenHash: null,
                  confirmTokenExpiresAt: null,
                  lastProviderEventAt: now,
                  lastProviderEventType: eventType,
                },
              },
            );
          } else {
            await Subscriber.updateOne(
              { email: clean },
              { $set: { lastProviderEventAt: now, lastProviderEventType: eventType } },
            );
          }
        }
      }
    },

    async findAndUpdateDeliveryByMessageId({ providerMessageId, incomingStatus, now }) {
      // Bounded atomic retry loop to guarantee monotonic transitions under concurrent events
      for (let attempt = 0; attempt < 5; attempt++) {
        const doc = await NewsletterDelivery.findOne({ providerMessageId })
          .select("_id campaignId emailNormalized status acceptedAt deliveredAt bouncedAt complainedAt failedAt")
          .lean();
        if (!doc) return { matched: false };

        const d = doc as Record<string, unknown>;
        const currentStatus = String(d.status || "pending");
        const nextStatus = resolveNextDeliveryStatus(currentStatus, incomingStatus);

        const setFields: Record<string, unknown> = { lastEventAt: now };
        if (nextStatus !== currentStatus) {
          setFields.status = nextStatus;
          if (nextStatus === "accepted" && !d.acceptedAt) setFields.acceptedAt = now;
          if (nextStatus === "delivered" && !d.deliveredAt) setFields.deliveredAt = now;
          if (nextStatus === "bounced" && !d.bouncedAt) setFields.bouncedAt = now;
          if (nextStatus === "complained" && !d.complainedAt) setFields.complainedAt = now;
          if (nextStatus === "failed" && !d.failedAt) setFields.failedAt = now;
        }

        const updated = await NewsletterDelivery.findOneAndUpdate(
          { _id: d._id, status: currentStatus },
          { $set: setFields },
          { returnDocument: "after" },
        ).lean();

        if (updated) {
          return {
            matched: true,
            campaignId: String(d.campaignId),
            emailNormalized: normalizeEmail(d.emailNormalized),
          };
        }
      }
      throw new Error("Concurrent delivery state conflict; retry webhook.");
    },

    async reconcileCampaign(campaignId) {
      await reconcileCampaignState(campaignId);
    },
  };
}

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
  const eventTimestamp = Number.isNaN(eventDate.getTime()) ? new Date() : eventDate;

  if (!eventId || !eventType) {
    return NextResponse.json({ error: "Missing event id or type." }, { status: 400 });
  }

  await dbConnect();

  const outcome = await processWebhookEventWithStore({
    store: createMongooseWebhookStore(),
    eventId,
    eventType,
    providerMessageId,
    eventTimestamp,
    data,
  });

  return NextResponse.json(outcome.body, { status: outcome.statusCode });
}
