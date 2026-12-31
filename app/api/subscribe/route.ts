import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import {
  DEFAULT_SUBSCRIBER_TOPICS,
  isPreviewDeployment,
  isValidEmail,
  normalizeEmail,
  sanitizeTopics,
} from "@/lib/newsletter-config";
import { buildConfirmUrl, createConfirmationToken } from "@/lib/newsletter-tokens";
import { resend, SENDER_NEWSLETTER, wrapInEmailTemplate } from "@/lib/email";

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
    const now = new Date();

    await dbConnect();

    const existing = await Subscriber.findOne({ email: cleanEmail });

    // Preserve authoritative states: NEVER downgrade confirmed, NEVER reactivate unsubscribed/suppressed/bounced/complained
    if (existing) {
      const curStatus = String(existing.status || "").toLowerCase();
      if (curStatus === "confirmed" && existing.active === true) {
        return NextResponse.json(
          { success: true, pending: false, message: NEUTRAL_SUCCESS_MESSAGE },
          { status: 200 },
        );
      }
      if (
        curStatus === "bounced" ||
        curStatus === "complained" ||
        curStatus === "suppressed" ||
        curStatus === "unsubscribed"
      ) {
        // Silent no-op with identical neutral message (prevents enumeration & suppression clearing)
        return NextResponse.json(
          { success: true, pending: true, message: NEUTRAL_SUCCESS_MESSAGE },
          { status: 200 },
        );
      }

      // Renew pending confirmation token without changing consent status to confirmed
      const { rawToken, tokenHash, expiresAt } = createConfirmationToken();
      existing.status = "pending";
      existing.active = false;
      existing.topics = topics;
      existing.consentRequestedAt = now;
      existing.consentSource = source;
      existing.consentEvidence = `renewed_form:${source}@${now.toISOString()}`;
      existing.confirmTokenHash = tokenHash;
      existing.confirmTokenExpiresAt = expiresAt;
      await existing.save();

      await maybeSendConfirmationEmail(cleanEmail, rawToken);

      return NextResponse.json(
        { success: true, pending: true, message: NEUTRAL_SUCCESS_MESSAGE },
        { status: 200 },
      );
    }

    const { rawToken, tokenHash, expiresAt } = createConfirmationToken();
    await Subscriber.create({
      email: cleanEmail,
      source,
      active: false,
      status: "pending",
      topics,
      consentStatus: "none",
      consentSource: source,
      consentEvidence: `web_form:${source}@${now.toISOString()}`,
      consentRequestedAt: now,
      confirmTokenHash: tokenHash,
      confirmTokenExpiresAt: expiresAt,
      tokenVersion: 1,
    });

    await maybeSendConfirmationEmail(cleanEmail, rawToken);

    return NextResponse.json(
      { success: true, pending: true, message: NEUTRAL_SUCCESS_MESSAGE },
      { status: 201 },
    );
  } catch (error) {
    // Handle concurrent duplicate-email insert cleanly without enumeration
    if ((error as { code?: number })?.code === 11000) {
      return NextResponse.json(
        { success: true, pending: true, message: NEUTRAL_SUCCESS_MESSAGE },
        { status: 200 },
      );
    }
    console.error("Subscription error");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

async function maybeSendConfirmationEmail(toEmail: string, rawToken: string): Promise<void> {
  // Enabled by default in production; set NEWSLETTER_CONFIRM_EMAIL_ENABLED=false to disable.
  if (isPreviewDeployment() || process.env.NEWSLETTER_CONFIRM_EMAIL_ENABLED === "false") {
    return;
  }
  if (!resend) return;

  try {
    const confirmUrl = buildConfirmUrl(rawToken);
    const html = wrapInEmailTemplate({
      title: "Confirm your CSwithBS newsletter subscription",
      preheader: "One quick click to confirm your email address.",
      contentHtml: `
        <p>You requested to receive CSwithBS newsletter updates.</p>
        <p>Please confirm your email address by clicking the button below. This link expires in 48 hours and can only be used once.</p>
        <p style="text-align:center;margin:24px 0;">
          <a href="${confirmUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#0284c7;color:#ffffff;font-weight:600;padding:12px 26px;border-radius:8px;text-decoration:none;">Confirm Subscription</a>
        </p>
        <p style="font-size:13px;color:#64748b;">If you did not request this, you can safely ignore this email — you will not be subscribed.</p>
      `,
      showUnsubscribe: false,
      isNewsletter: false,
    });
    await resend.emails.send({
      from: SENDER_NEWSLETTER,
      to: toEmail,
      subject: "Confirm your CSwithBS newsletter subscription",
      html,
    });
  } catch {
    // Do not expose provider errors or log raw email/token
    console.error("Confirmation email dispatch failed");
  }
}
