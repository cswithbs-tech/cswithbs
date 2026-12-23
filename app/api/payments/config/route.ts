import { NextResponse } from "next/server";
import { getSiteSettings } from "@/lib/settings";
import { parseProPaymentConfig } from "@/lib/pro-settings";

export const revalidate = 60;

export async function GET() {
  const settings = await getSiteSettings();
  const config = parseProPaymentConfig(settings);
  return NextResponse.json(config);
}
