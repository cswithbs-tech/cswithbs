import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { getSiteSettings } from "@/lib/settings";
import {
  getProAmountInPaise,
  parseProPaymentConfig,
} from "@/lib/pro-settings";

export const dynamic = "force-dynamic";

interface SessionUser {
  id?: string;
  email?: string | null;
  name?: string | null;
}

export async function POST() {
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

    await dbConnect();
    const dbUser = await User.findById(sessionUser.id)
      .select("isPremium roles email name")
      .lean();
    if (!dbUser) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (
      dbUser.isPremium ||
      (Array.isArray(dbUser.roles) && dbUser.roles.includes("PREMIUM"))
    ) {
      return NextResponse.json(
        { error: "Your account already has Lifetime PRO access." },
        { status: 400 },
      );
    }

    const amountPaise = getProAmountInPaise(config.priceLabel);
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
          userId: sessionUser.id,
          email: dbUser.email || sessionUser.email || "",
          plan: "CSwithBS Lifetime PRO",
        },
      }),
    });

    const rzpData = await rzpRes.json();
    if (!rzpRes.ok || !rzpData?.id) {
      console.error("Razorpay order creation failed:", rzpData);
      return NextResponse.json(
        {
          error:
            rzpData?.error?.description ||
            "Could not initialize Razorpay checkout. Please try again.",
        },
        { status: 502 },
      );
    }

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
