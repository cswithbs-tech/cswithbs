import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { getRazorpayMode } from "@/lib/pro-settings";
import {
  RAZORPAY_ORDER_ID_REGEX,
  RAZORPAY_PAYMENT_ID_REGEX,
  verifyRazorpaySignature,
  type RazorpayRemoteOrder,
  type RazorpayRemotePayment,
} from "@/lib/razorpay-verify";
import { fulfillRazorpayOrder } from "@/lib/payment-fulfillment";
import { RAZORPAY_ENABLED, disabledFeatureResponse } from "@/lib/features";

export const dynamic = "force-dynamic";

interface SessionUser {
  id?: string;
}

export async function POST(req: Request) {
  if (!RAZORPAY_ENABLED) {
    return disabledFeatureResponse("Razorpay Checkout");
  }
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as SessionUser | undefined;
    if (!session || !sessionUser?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keyId || !keySecret) {
      return NextResponse.json(
        { error: "Razorpay credentials are not configured." },
        { status: 503 },
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid request payload." },
        { status: 400 },
      );
    }

    const orderId =
      typeof body?.razorpay_order_id === "string"
        ? body.razorpay_order_id.trim()
        : "";
    const paymentId =
      typeof body?.razorpay_payment_id === "string"
        ? body.razorpay_payment_id.trim()
        : "";
    const signature =
      typeof body?.razorpay_signature === "string"
        ? body.razorpay_signature.trim()
        : "";

    if (!orderId || !paymentId || !signature) {
      return NextResponse.json(
        { error: "Missing Razorpay payment verification fields." },
        { status: 400 },
      );
    }

    if (
      !RAZORPAY_ORDER_ID_REGEX.test(orderId) ||
      !RAZORPAY_PAYMENT_ID_REGEX.test(paymentId)
    ) {
      return NextResponse.json(
        { error: "Malformed Razorpay payment identifiers." },
        { status: 400 },
      );
    }

    if (!verifyRazorpaySignature(orderId, paymentId, signature, keySecret)) {
      return NextResponse.json(
        { error: "Payment signature verification failed." },
        { status: 400 },
      );
    }

    // Independently fetch order & payment from Razorpay API with timeout
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const [orderRes, paymentRes] = await Promise.all([
      fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`, {
        headers: { Authorization: `Basic ${authHeader}` },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      }),
      fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
        {
          headers: { Authorization: `Basic ${authHeader}` },
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        },
      ),
    ]);

    if (!orderRes.ok || !paymentRes.ok) {
      return NextResponse.json(
        { error: "Unable to confirm payment status with Razorpay right now." },
        { status: 502 },
      );
    }

    const remoteOrder = (await orderRes.json()) as RazorpayRemoteOrder;
    const remotePayment = (await paymentRes.json()) as RazorpayRemotePayment;

    if (remoteOrder.id !== orderId || remotePayment.id !== paymentId || remotePayment.order_id !== orderId) {
      return NextResponse.json(
        { error: "Payment does not match the specified order." },
        { status: 400 },
      );
    }

    const result = await fulfillRazorpayOrder({
      orderId,
      paymentId,
      amountPaise: Number(remotePayment.amount),
      currency: String(remotePayment.currency || ""),
      paymentStatus: String(remotePayment.status || ""),
      activeMode: getRazorpayMode(keyId),
      source: "verify",
      actorUserId: String(sessionUser.id),
      remoteOrderUserId: String(remoteOrder.notes?.userId || ""),
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status },
      );
    }

    return NextResponse.json({
      success: true,
      alreadyVerified: result.alreadyFulfilled,
      message: result.alreadyFulfilled
        ? "Payment already verified! Your Lifetime PRO access is active."
        : "Payment verified! Welcome to CSwithBS Lifetime PRO.",
      paymentId: result.paymentId,
    });
  } catch (error) {
    console.error("Razorpay verification error:", error);
    return NextResponse.json(
      { error: "Failed to verify payment" },
      { status: 500 },
    );
  }
}
