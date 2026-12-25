import crypto from "crypto";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import PaymentOrder from "@/models/PaymentOrder";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import Notification from "@/models/Notification";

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
      };
    };
  };
}

export async function POST(req: Request) {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return NextResponse.json(
        { error: "Razorpay webhook secret is not configured." },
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
    const amount = Number(payment?.amount || 0);
    const currency = String(payment?.currency || "").toUpperCase();
    const status = String(payment?.status || "").toLowerCase();

    if (!orderId || !paymentId || status !== "captured") {
      return NextResponse.json({ received: true, skipped: true });
    }

    await dbConnect();

    const orderDoc = await PaymentOrder.findOne({ orderId }).lean();
    if (!orderDoc) {
      // Unknown order (e.g. from another product sharing the same Razorpay account)
      return NextResponse.json({ received: true, ignored: "unknown_order" });
    }

    if (
      amount !== Number(orderDoc.expectedAmountPaise) ||
      currency !== String(orderDoc.currency || "INR").toUpperCase()
    ) {
      console.error("Razorpay webhook amount/currency mismatch:", { orderId });
      return NextResponse.json(
        { error: "Amount or currency mismatch." },
        { status: 400 },
      );
    }

    const userId = String(orderDoc.user);
    const normalizedPaymentId = paymentId.toUpperCase();

    // Idempotent atomic claim
    const claimed = await PaymentOrder.findOneAndUpdate(
      { orderId, status: "created" },
      { $set: { status: "paid", paymentId, paidAt: new Date() } },
      { new: true },
    ).lean();

    if (!claimed) {
      const dbUser = await User.findById(userId).select("isPremium").lean();
      if (dbUser && !dbUser.isPremium) {
        await User.findByIdAndUpdate(userId, {
          $set: { isPremium: true, premiumExpiryDate: null },
          $addToSet: { roles: "PREMIUM" },
        });
      }
      return NextResponse.json({ received: true, alreadyProcessed: true });
    }

    try {
      await PaymentRequest.create({
        user: userId,
        method: "razorpay_checkout",
        amountLabel: orderDoc.amountLabel,
        utrNumber: normalizedPaymentId,
        note: `Order ID: ${orderId} (Webhook)`,
        status: "approved",
        adminNote: "Auto-verified via Razorpay Webhook",
        reviewedBy: "Razorpay Webhook",
        reviewedAt: new Date(),
      });
    } catch (err: unknown) {
      const mongoErr = err as { code?: number };
      if (mongoErr?.code !== 11000) throw err;
    }

    await User.findByIdAndUpdate(userId, {
      $set: { isPremium: true, premiumExpiryDate: null },
      $addToSet: { roles: "PREMIUM" },
    });

    await Notification.create({
      type: "PERSONAL",
      recipient: userId,
      title: "Welcome to CSwithBS Lifetime PRO!",
      message: `Your Razorpay payment (${paymentId}) has been confirmed. Your permanent PRO access is now active.`,
      link: "/courses",
    });

    return NextResponse.json({ received: true, upgraded: true });
  } catch (error) {
    console.error("Razorpay webhook error:", error);
    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 },
    );
  }
}
