import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import PaymentOrder from "@/models/PaymentOrder";
import PaymentRequest from "@/models/PaymentRequest";
import { getSiteSettings } from "@/lib/settings";
import {
  getRazorpayMode,
  hasActiveProAccess,
  parseProPaymentConfig,
  parseProPriceToPaise,
} from "@/lib/pro-settings";
import { RAZORPAY_ENABLED, disabledFeatureResponse } from "@/lib/features";

export const dynamic = "force-dynamic";

interface SessionUser {
  id?: string;
  email?: string | null;
  name?: string | null;
}

export async function POST() {
  if (!RAZORPAY_ENABLED) {
    return disabledFeatureResponse("Razorpay Checkout");
  }
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as SessionUser | undefined;
    if (!session || !sessionUser?.id) {
      return NextResponse.json(
        { error: "Please sign in before starting checkout." },
        { status: 401 },
      );
    }

    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keyId || !keySecret) {
      return NextResponse.json(
        { error: "Razorpay API keys are not configured on the server yet." },
        { status: 503 },
      );
    }

    const settings = await getSiteSettings();
    const config = parseProPaymentConfig(settings);
    if (!config.paymentsEnabled || !config.razorpayEnabled) {
      return NextResponse.json(
        { error: "Razorpay checkout is currently disabled." },
        { status: 403 },
      );
    }

    const amountPaise = parseProPriceToPaise(config.priceLabel);
    if (amountPaise === null || amountPaise < 100) {
      return NextResponse.json(
        { error: "Configured PRO price is invalid. Please contact support." },
        { status: 500 },
      );
    }

    await dbConnect();
    const dbUser = await User.findById(sessionUser.id)
      .select("isPremium roles premiumExpiryDate email name")
      .lean();
    if (!dbUser) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (
      hasActiveProAccess({
        isPremium: dbUser.isPremium,
        roles: dbUser.roles as string[],
        premiumExpiryDate: dbUser.premiumExpiryDate,
      })
    ) {
      return NextResponse.json(
        { error: "Your account already has active PRO access." },
        { status: 400 },
      );
    }

    const pendingManual = await PaymentRequest.findOne({
      user: sessionUser.id,
      status: "pending",
    })
      .select("_id")
      .lean();
    if (pendingManual) {
      return NextResponse.json(
        {
          error:
            "You already have a pending UPI payment under review. Please wait for verification before starting another payment.",
        },
        { status: 409 },
      );
    }

    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    const recentOrders = await PaymentOrder.countDocuments({
      user: sessionUser.id,
      createdAt: { $gte: tenMinutesAgo },
    });
    if (recentOrders >= 5) {
      return NextResponse.json(
        {
          error: "Too many checkout attempts. Please wait a few minutes and try again.",
        },
        { status: 429 },
      );
    }

    const receipt = `pro_${sessionUser.id.slice(-8)}_${Date.now()}`.slice(0, 40);
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString("base64");

    const rzpRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        receipt,
        notes: {
          userId: String(sessionUser.id),
          email: dbUser.email || sessionUser.email || "",
          plan: "CSwithBS Lifetime PRO",
        },
      }),
    });

    const rzpData = await rzpRes.json();
    if (!rzpRes.ok || !rzpData?.id) {
      console.error("Razorpay order creation failed:", rzpData?.error?.code || rzpRes.status);
      return NextResponse.json(
        {
          error:
            rzpData?.error?.description ||
            "Could not initialize Razorpay checkout. Please try again.",
        },
        { status: 502 },
      );
    }

    const mode = getRazorpayMode(keyId);
    await PaymentOrder.create({
      orderId: rzpData.id,
      user: sessionUser.id,
      expectedAmountPaise: Number(rzpData.amount),
      amountLabel: config.priceLabel,
      currency: String(rzpData.currency || "INR").toUpperCase(),
      mode,
      status: "created",
    });

    return NextResponse.json({
      orderId: rzpData.id,
      amount: rzpData.amount,
      currency: rzpData.currency || "INR",
      keyId,
    });
  } catch (error) {
    console.error("Failed to create Razorpay order:", error);
    return NextResponse.json(
      { error: "Failed to initialize checkout" },
      { status: 500 },
    );
  }
}
