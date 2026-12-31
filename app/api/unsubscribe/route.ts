import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import { escapeRegex, getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import { isValidEmail, normalizeEmail } from "@/lib/newsletter-config";
import { verifyRecipientToken } from "@/lib/newsletter-tokens";

const NEUTRAL_UNSUB_MESSAGE =
  "Your unsubscribe request has been processed. You will no longer receive CSwithBS newsletter broadcasts.";

export async function GET() {
  // Never mutate state on GET (prevents email link scanners / prefetchers from unsubscribing users)
  return NextResponse.json(
    { error: "Method Not Allowed. Unsubscribing requires a POST request." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`unsubscribe:${ip}`, 30, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const url = new URL(req.url);
    const queryToken = url.searchParams.get("token")?.trim() || "";
    const contentType = (req.headers.get("content-type") || "").toLowerCase();

    let opaqueToken = queryToken;
    let legacyEmail = "";

    if (contentType.includes("application/x-www-form-urlencoded")) {
      // RFC 8058 one-click POST: body is `List-Unsubscribe=One-Click` (no login/cookies required)
      const formText = await req.text();
      const params = new URLSearchParams(formText);
      if (!opaqueToken) {
        opaqueToken = (params.get("token") || "").trim();
      }
    } else {
      const body = await req.json().catch(() => ({}));
      if (typeof body?.token === "string" && body.token.trim()) {
        opaqueToken = body.token.trim();
      }
      if (typeof body?.email === "string" && body.email.trim()) {
        legacyEmail = normalizeEmail(body.email);
      }
    }

    await dbConnect();
    const now = new Date();

    if (opaqueToken) {
      const verified = verifyRecipientToken(opaqueToken);
      if (!verified.valid) {
        return NextResponse.json(
          { error: "Invalid unsubscribe token." },
          { status: 400 },
        );
      }

      const sub = await Subscriber.findById(verified.subscriberId);
      if (sub && Number(sub.tokenVersion || 1) === verified.tokenVersion) {
        // Idempotent global opt-out; preserve terminal bounce/complaint statuses
        const curStatus = String(sub.status || "").toLowerCase();
        sub.active = false;
        sub.unsubscribedAt = sub.unsubscribedAt || now;
        sub.confirmTokenHash = null;
        sub.confirmTokenExpiresAt = null;
        if (curStatus !== "complained" && curStatus !== "bounced") {
          sub.status = "unsubscribed";
          sub.suppressionReason = sub.suppressionReason || "user_unsubscribed";
        }
        await sub.save();
      }

      return NextResponse.json({
        success: true,
        message: NEUTRAL_UNSUB_MESSAGE,
      });
    }

    // Privacy-preserving legacy transition path by email (zero account enumeration)
    if (!legacyEmail || !isValidEmail(legacyEmail)) {
      return NextResponse.json(
        { error: "Please provide a valid unsubscribe token or email address." },
        { status: 400 },
      );
    }

    const subscriber = await Subscriber.findOne({
      email: { $regex: `^${escapeRegex(legacyEmail)}$`, $options: "i" },
    });

    if (subscriber) {
      const curStatus = String(subscriber.status || "").toLowerCase();
      subscriber.active = false;
      subscriber.unsubscribedAt = subscriber.unsubscribedAt || now;
      subscriber.confirmTokenHash = null;
      subscriber.confirmTokenExpiresAt = null;
      if (curStatus !== "complained" && curStatus !== "bounced") {
        subscriber.status = "unsubscribed";
        subscriber.suppressionReason = subscriber.suppressionReason || "user_unsubscribed";
      }
      await subscriber.save();
    }

    return NextResponse.json({
      success: true,
      message: NEUTRAL_UNSUB_MESSAGE,
    });
  } catch {
    console.error("Unsubscribe error");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
