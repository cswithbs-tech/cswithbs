import { NextResponse } from "next/server";
import { getSiteSettings } from "@/lib/settings";
import { parseProPaymentConfig } from "@/lib/pro-settings";
import { RAZORPAY_ENABLED } from "@/lib/features";

export const revalidate = 60;

export async function GET() {
  const settings = await getSiteSettings();
  const rawConfig = parseProPaymentConfig(settings);
  const config = RAZORPAY_ENABLED
    ? rawConfig
    : { ...rawConfig, razorpayEnabled: false, razorpayUrl: "" };
  return NextResponse.json(config);
}
