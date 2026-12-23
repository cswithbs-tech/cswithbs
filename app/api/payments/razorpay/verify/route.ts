import crypto from "crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import Notification from "@/models/Notification";
import { getSiteSettings } from "@/lib/settings";
import { parseProPaymentConfig } from "@/lib/pro-settings";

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

    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keySecret) {
      return NextResponse.json(
        { error: "Razorpay secret key is not configured." },
        { status: 503 },
      );
    }

    const body = await req.json();
    const orderId = String(body?.razorpay_order_id || "").trim();
    const paymentId = String(body?.razorpay_payment_id || "").trim();
    const signature = String(body?.razorpay_signature || "").trim();

    if (!orderId || !paymentId || !signature) {
      return NextResponse.json(
        { error: "Missing Razorpay payment verification fields." },
        { status: 400 },
      );
    }

    // Verify HMAC-SHA256 signature using constant-time comparison
    const expectedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    const sigBuffer = Buffer.from(signature, "utf8");
    const expectedBuffer = Buffer.from(expectedSignature, "utf8");

    if (
      sigBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(sigBuffer, expectedBuffer)
    ) {
      return NextResponse.json(
        { error: "Payment signature verification failed." },
        { status: 400 },
      );
    }

    const settings = await getSiteSettings();
    const config = parseProPaymentConfig(settings);

    await dbConnect();

    const existing = await PaymentRequest.findOne({ utrNumber: paymentId.toUpperCase() }).lean();
    if (!existing) {
      await PaymentRequest.create({
        user: sessionUser.id,
        method: "razorpay_checkout",
        amountLabel: config.priceLabel,
        utrNumber: paymentId.toUpperCase(),
        note: `Order ID: ${orderId}`,
        status: "approved",
        adminNote: "Auto-verified via Razorpay Checkout",
        reviewedBy: "Razorpay Auto-Verify",
        reviewedAt: new Date(),
      });
    }

    await User.findByIdAndUpdate(sessionUser.id, {
      $set: { isPremium: true, premiumExpiryDate: null },
      $addToSet: { roles: "PREMIUM" },
    });

    await Notification.create({
      type: "PERSONAL",
      recipient: sessionUser.id,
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
