import crypto from "crypto";
import { NextResponse } from "next/server";
import { getRazorpayMode } from "@/lib/pro-settings";
import { fulfillRazorpayOrder } from "@/lib/payment-fulfillment";
import { RAZORPAY_ENABLED, disabledFeatureResponse } from "@/lib/features";

export const dynamic = "force-dynamic";

function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  webhookSecret: string,
): boolean {
  if (!rawBody || !signature || !webhookSecret) return false;
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  const sigBuf = Buffer.from(signature, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        notes?: Record<string, unknown>;
      };
    };
  };
}

export async function POST(req: Request) {
  if (!RAZORPAY_ENABLED) {
    return disabledFeatureResponse("Razorpay Webhook");
  }
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    if (!webhookSecret || !keyId) {
      return NextResponse.json(
        { error: "Razorpay webhook is not fully configured." },
        { status: 503 },
      );
    }

    const signature = req.headers.get("x-razorpay-signature")?.trim() || "";
    const rawBody = await req.text();

    if (!verifyWebhookSignature(rawBody, signature, webhookSecret)) {
      return NextResponse.json(
        { error: "Invalid webhook signature." },
        { status: 400 },
      );
    }

    let payload: RazorpayWebhookPayload;
    try {
      payload = JSON.parse(rawBody) as RazorpayWebhookPayload;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const event = payload?.event || "";
    if (event !== "payment.captured" && event !== "order.paid") {
      return NextResponse.json({ received: true, ignored: event });
    }

    const payment = payload?.payload?.payment?.entity;
    const orderId = String(payment?.order_id || "").trim();
    const paymentId = String(payment?.id || "").trim();

    if (!orderId || !paymentId) {
      return NextResponse.json({ received: true, skipped: true });
    }

    const result = await fulfillRazorpayOrder({
      orderId,
      paymentId,
      amountPaise: Number(payment?.amount || 0),
      currency: String(payment?.currency || ""),
      paymentStatus: String(payment?.status || ""),
      activeMode: getRazorpayMode(keyId),
      source: "webhook",
      ...(payment?.notes?.userId !== undefined
        ? { remoteOrderUserId: String(payment.notes.userId || "") }
        : {}),
    });

    if (!result.ok) {
      // Unknown orders belonging to other products on the same Razorpay account can safely be ignored
      if (result.code === "order_not_found") {
        return NextResponse.json({ received: true, ignored: "unknown_order" });
      }
      // Return non-2xx on transient/user/mismatch errors so Razorpay retries or flags in Dashboard
      return NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status },
      );
    }

    return NextResponse.json({
      received: true,
      upgraded: !result.alreadyFulfilled,
      alreadyProcessed: result.alreadyFulfilled,
    });
  } catch (error) {
    console.error("Razorpay webhook error:", error);
    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 },
    );
  }
}
