import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentOrder from "@/models/PaymentOrder";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import Notification from "@/models/Notification";
import {
  RAZORPAY_ORDER_ID_REGEX,
  RAZORPAY_PAYMENT_ID_REGEX,
  validateRazorpayRemoteEntities,
  verifyRazorpaySignature,
  type RazorpayRemoteOrder,
  type RazorpayRemotePayment,
} from "@/lib/razorpay-verify";

export const dynamic = "force-dynamic";

interface SessionUser {
  id?: string;
}

export async function POST(req: Request) {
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

    await dbConnect();

    const userId = String(sessionUser.id);
    const normalizedPaymentId = paymentId.toUpperCase();

    // 1. Verify order exists in our DB and belongs to this exact authenticated user
    const orderDoc = await PaymentOrder.findOne({ orderId }).lean();
    if (!orderDoc) {
      return NextResponse.json(
        { error: "Order not found or was not created by this platform." },
        { status: 404 },
      );
    }

    if (String(orderDoc.user) !== userId) {
      return NextResponse.json(
        { error: "This order does not belong to your account." },
        { status: 403 },
      );
    }

    // Idempotency: if already marked paid for this exact user/order/payment, ensure PRO is actually active
    if (orderDoc.status === "paid") {
      if (orderDoc.paymentId === paymentId) {
        const dbUser = await User.findById(userId).select("isPremium roles").lean();
        if (dbUser && !dbUser.isPremium) {
          await User.findByIdAndUpdate(userId, {
            $set: { isPremium: true, premiumExpiryDate: null },
            $addToSet: { roles: "PREMIUM" },
          });
        }
        return NextResponse.json({
          success: true,
          alreadyVerified: true,
          message: "Payment already verified! Your Lifetime PRO access is active.",
          paymentId,
        });
      }
      return NextResponse.json(
        { error: "This order has already been settled with a different payment." },
        { status: 409 },
      );
    }

    // 2. Reject any payment ID that has already been redeemed
    const existingPayment = await PaymentRequest.findOne({
      utrNumber: normalizedPaymentId,
    }).lean();
    if (existingPayment) {
      return NextResponse.json(
        { error: "This payment ID has already been redeemed." },
        { status: 409 },
      );
    }

    // 3. Independently verify order & payment state directly against Razorpay's API
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const [orderRes, paymentRes] = await Promise.all([
      fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`, {
        headers: { Authorization: `Basic ${authHeader}` },
        cache: "no-store",
      }),
      fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
        {
          headers: { Authorization: `Basic ${authHeader}` },
          cache: "no-store",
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

    const remoteCheck = validateRazorpayRemoteEntities({
      order: remoteOrder,
      payment: remotePayment,
      expectedOrderId: orderId,
      expectedPaymentId: paymentId,
      expectedUserId: userId,
      expectedAmountPaise: Number(orderDoc.expectedAmountPaise),
      expectedCurrency: String(orderDoc.currency || "INR"),
    });

    if (!remoteCheck.ok) {
      return NextResponse.json(
        { error: remoteCheck.error },
        { status: remoteCheck.status },
      );
    }

    // 4. Atomically claim the order so concurrent duplicate requests cannot double-activate
    const claimedOrder = await PaymentOrder.findOneAndUpdate(
      { orderId, user: userId, status: "created" },
      {
        $set: {
          status: "paid",
          paymentId,
          paidAt: new Date(),
        },
      },
      { new: true },
    ).lean();

    if (!claimedOrder) {
      const latestOrder = await PaymentOrder.findOne({ orderId }).lean();
      if (
        latestOrder?.status === "paid" &&
        String(latestOrder.user) === userId &&
        latestOrder.paymentId === paymentId
      ) {
        return NextResponse.json({
          success: true,
          alreadyVerified: true,
          message: "Payment already verified! Your Lifetime PRO access is active.",
          paymentId,
        });
      }
      return NextResponse.json(
        { error: "Payment order was already processed." },
        { status: 409 },
      );
    }

    // 5. Record PaymentRequest (unique utrNumber enforces single redemption across all accounts)
    try {
      await PaymentRequest.create({
        user: userId,
        method: "razorpay_checkout",
        amountLabel: orderDoc.amountLabel,
        utrNumber: normalizedPaymentId,
        note: `Order ID: ${orderId}`,
        status: "approved",
        adminNote: "Auto-verified via Razorpay Checkout",
        reviewedBy: "Razorpay Auto-Verify",
        reviewedAt: new Date(),
      });
    } catch (createErr: unknown) {
      const mongoErr = createErr as { code?: number };
      if (mongoErr?.code === 11000) {
        return NextResponse.json(
          { error: "This payment ID has already been redeemed." },
          { status: 409 },
        );
      }
      throw createErr;
    }

    // 6. Grant Lifetime PRO permanently & send one welcome notification
    await User.findByIdAndUpdate(userId, {
      $set: { isPremium: true, premiumExpiryDate: null },
      $addToSet: { roles: "PREMIUM" },
    });

    await Notification.create({
      type: "PERSONAL",
      recipient: userId,
      title: "Welcome to CSwithBS Lifetime PRO!",
      message: `Your Razorpay payment (${paymentId}) has been verified automatically. Your permanent PRO access is now active.`,
      link: "/courses",
    });

    return NextResponse.json({
      success: true,
      message: "Payment verified! Welcome to CSwithBS Lifetime PRO.",
      paymentId,
    });
  } catch (error) {
    console.error("Razorpay verification error:", error);
    return NextResponse.json(
      { error: "Failed to verify payment" },
      { status: 500 },
    );
  }
}
