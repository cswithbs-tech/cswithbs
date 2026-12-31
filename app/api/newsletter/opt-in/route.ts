import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import User from "@/models/User";
import {
  DEFAULT_SUBSCRIBER_TOPICS,
  normalizeEmail,
} from "@/lib/newsletter-config";
import { verifySameOriginRequest } from "@/lib/newsletter-security";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    const email = normalizeEmail(session?.user?.email);
    if (!session || !email) {
      return NextResponse.json({ authenticated: false, subscribed: false, decided: true });
    }

    await dbConnect();
    const sub = await Subscriber.findOne({ email })
      .select("status active consentStatus")
      .lean();

    if (!sub) {
      return NextResponse.json({
        authenticated: true,
        subscribed: false,
        status: "none",
        decided: false,
      });
    }

    const s = sub as { status?: string; active?: boolean; consentStatus?: string };
    const st = String(s.status || "").toLowerCase();
    const isConfirmed =
      st === "confirmed" &&
      s.active === true &&
      (s.consentStatus === "double_opt_in" || s.consentStatus === "explicit");
    const isTerminal = ["bounced", "complained", "suppressed", "unsubscribed"].includes(st);

    return NextResponse.json({
      authenticated: true,
      subscribed: isConfirmed,
      status: st || (s.active ? "legacy" : "unsubscribed"),
      decided: isConfirmed || isTerminal,
    });
  } catch {
    return NextResponse.json({ error: "Failed to check newsletter status" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }

    const session = await getServerSession(authOptions);
    const email = normalizeEmail(session?.user?.email);
    if (!session || !email) {
      return NextResponse.json({ error: "Sign in required." }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const action = typeof body?.action === "string" ? body.action.trim() : "";
    if (action !== "subscribe" && action !== "unsubscribe") {
      return NextResponse.json(
        { error: "Explicit action required: 'subscribe' or 'unsubscribe'." },
        { status: 400 },
      );
    }

    await dbConnect();
    const now = new Date();

    const user = await User.findOne({ email }).select("roles emailVerified").lean();
    if (!user) {
      return NextResponse.json({ error: "Account not found." }, { status: 404 });
    }

    const existing = await Subscriber.findOne({ email });

    if (action === "unsubscribe") {
      if (existing) {
        const cur = String(existing.status || "").toLowerCase();
        existing.active = false;
        existing.unsubscribedAt = existing.unsubscribedAt || now;
        if (cur !== "complained" && cur !== "bounced") {
          existing.status = "unsubscribed";
          existing.suppressionReason = existing.suppressionReason || "user_unsubscribed";
        }
        await existing.save();
      }
      return NextResponse.json({
        success: true,
        subscribed: false,
        message: "You have been unsubscribed from CSwithBS newsletters.",
      });
    }

    // Explicit opt-in by authenticated user: NEVER override hard bounces or complaints!
    if (existing) {
      const cur = String(existing.status || "").toLowerCase();
      if (cur === "bounced" || cur === "complained" || cur === "suppressed") {
        return NextResponse.json(
          {
            error: "This email address is currently suppressed and cannot be automatically subscribed.",
          },
          { status: 409 },
        );
      }
      existing.status = "confirmed";
      existing.active = true;
      existing.consentStatus = "explicit";
      existing.consentSource = "authenticated_prompt";
      existing.consentEvidence = `user_opt_in_click:${email}@${now.toISOString()}`;
      existing.confirmedAt = now;
      existing.confirmTokenHash = null;
      existing.confirmTokenExpiresAt = null;
      if (!Array.isArray(existing.topics) || existing.topics.length === 0) {
        existing.topics = [...DEFAULT_SUBSCRIBER_TOPICS];
      }
      await existing.save();
    } else {
      await Subscriber.create({
        email,
        source: "google-login-prompt",
        active: true,
        status: "confirmed",
        topics: [...DEFAULT_SUBSCRIBER_TOPICS],
        consentStatus: "explicit",
        consentSource: "authenticated_prompt",
        consentEvidence: `user_opt_in_click:${email}@${now.toISOString()}`,
        consentRequestedAt: now,
        confirmedAt: now,
        tokenVersion: 1,
      });
    }

    return NextResponse.json({
      success: true,
      subscribed: true,
      message: "Subscribed! You'll now receive CSwithBS updates and greetings.",
    });
  } catch {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
