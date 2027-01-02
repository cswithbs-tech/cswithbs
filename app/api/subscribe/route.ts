import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import {
  DEFAULT_SUBSCRIBER_TOPICS,
  isValidEmail,
  normalizeEmail,
  sanitizeTopics,
} from "@/lib/newsletter-config";
import { requestNewsletterConfirmation } from "@/lib/newsletter-confirmation";

const NEUTRAL_SUCCESS_MESSAGE =
  "Thank you! If this email is eligible, please check your inbox to confirm your CSwithBS newsletter subscription.";

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`subscribe:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many subscription requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const body = await req.json().catch(() => ({}));
    const cleanEmail = normalizeEmail(body?.email);
    if (!isValidEmail(cleanEmail)) {
      return NextResponse.json(
        { error: "Please enter a valid email address" },
        { status: 400 },
      );
    }

    const source =
      typeof body?.source === "string" && body.source.trim()
        ? body.source.trim().slice(0, 60)
        : "homepage";
    const requestedTopics = sanitizeTopics(body?.topics);
    const topics =
      requestedTopics.length > 0 ? requestedTopics : [...DEFAULT_SUBSCRIBER_TOPICS];

    await dbConnect();

    await requestNewsletterConfirmation({
      email: cleanEmail,
      source,
      consentSource: source,
      evidenceTag: `web_form:${source}`,
      topics,
      allowResubscribeFromUnsubscribed: false,
    });

    // Always return the same neutral response to prevent address enumeration
    return NextResponse.json({ success: true, message: NEUTRAL_SUCCESS_MESSAGE });
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      return NextResponse.json({ success: true, message: NEUTRAL_SUCCESS_MESSAGE });
    }
    console.error("Subscription error");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
