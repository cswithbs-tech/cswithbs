import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import { NEWSLETTER_TOPICS, sanitizeTopics } from "@/lib/newsletter-config";
import { verifyRecipientToken } from "@/lib/newsletter-tokens";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const token = searchParams.get("token")?.trim() || "";
    const verified = verifyRecipientToken(token);
    if (!verified.valid) {
      return NextResponse.json(
        { error: "Invalid or expired preferences link." },
        { status: 400 },
      );
    }

    await dbConnect();
    const sub = await Subscriber.findById(verified.subscriberId)
      .select("status active topics tokenVersion")
      .lean();

    if (!sub || Number((sub as { tokenVersion?: number }).tokenVersion || 1) !== verified.tokenVersion) {
      return NextResponse.json(
        { error: "Invalid or expired preferences link." },
        { status: 404 },
      );
    }

    const s = sub as { status?: string; active?: boolean; topics?: string[] };
    // Never expose raw email address in unauthenticated preferences response
    return NextResponse.json({
      status: s.status || (s.active ? "confirmed" : "unsubscribed"),
      subscribed: s.status === "confirmed" && s.active !== false,
      topics: Array.isArray(s.topics) ? s.topics : [],
      availableTopics: NEWSLETTER_TOPICS,
    });
  } catch {
    console.error("Preferences GET error");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`nl-prefs:${ip}`, 20, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const body = await req.json().catch(() => ({}));
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const action = typeof body?.action === "string" ? body.action.trim() : "";

    const verified = verifyRecipientToken(token);
    if (!verified.valid) {
      return NextResponse.json(
        { error: "Invalid preferences link." },
        { status: 400 },
      );
    }

    await dbConnect();
    const sub = await Subscriber.findById(verified.subscriberId);
    if (!sub || Number(sub.tokenVersion || 1) !== verified.tokenVersion) {
      return NextResponse.json(
        { error: "Preferences record not found." },
        { status: 404 },
      );
    }

    if (action === "unsubscribe") {
      const curStatus = String(sub.status || "").toLowerCase();
      sub.active = false;
      sub.unsubscribedAt = sub.unsubscribedAt || new Date();
      sub.confirmTokenHash = null;
      sub.confirmTokenExpiresAt = null;
      if (curStatus !== "complained" && curStatus !== "bounced") {
        sub.status = "unsubscribed";
        sub.suppressionReason = sub.suppressionReason || "user_unsubscribed";
      }
      await sub.save();
      return NextResponse.json({
        success: true,
        status: sub.status,
        subscribed: false,
        topics: sub.topics || [],
        message: "You have been globally unsubscribed from all CSwithBS newsletters.",
      });
    }

    if (action === "update_topics") {
      // Global opt-out and suppressions are authoritative — topics update cannot reactivate
      const curStatus = String(sub.status || "").toLowerCase();
      if (["unsubscribed", "bounced", "complained", "suppressed"].includes(curStatus) || !sub.active) {
        return NextResponse.json(
          {
            error:
              "You are currently unsubscribed or suppressed. Topic changes cannot reactivate an opted-out subscription.",
          },
          { status: 409 },
        );
      }

      const nextTopics = sanitizeTopics(body?.topics);
      sub.topics = nextTopics;
      await sub.save();
      return NextResponse.json({
        success: true,
        status: sub.status,
        subscribed: sub.status === "confirmed" && sub.active !== false,
        topics: nextTopics,
        message: "Your newsletter topic preferences have been saved.",
      });
    }

    return NextResponse.json(
      { error: "Invalid action. Use 'update_topics' or 'unsubscribe'." },
      { status: 400 },
    );
  } catch {
    console.error("Preferences POST error");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
