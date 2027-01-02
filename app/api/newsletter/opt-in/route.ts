import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import User from "@/models/User";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import {
  DEFAULT_SUBSCRIBER_TOPICS,
  NEWSLETTER_TOPICS,
  normalizeEmail,
  sanitizeTopics,
} from "@/lib/newsletter-config";
import { verifySameOriginRequest } from "@/lib/newsletter-security";
import {
  buildSafeConsentRepairSet,
  requestNewsletterConfirmation,
} from "@/lib/newsletter-confirmation";
import { computeMemberNewsletterState } from "@/lib/newsletter-ui-state";
import type { SubscriberLike } from "@/lib/newsletter-eligibility";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    const email = normalizeEmail(session?.user?.email);
    if (!session || !email) {
      return NextResponse.json({
        authenticated: false,
        subscribed: false,
        decided: true,
        promptKind: "none",
      });
    }

    await dbConnect();
    const [user, sub] = await Promise.all([
      User.findOne({ email })
        .select(
          "roles emailVerified newsletterSignupSource newsletterOnboardingVersion newsletterPromptPresentedAt newsletterPromptDismissedAt newsletterPromptDecision",
        )
        .lean(),
      Subscriber.findOne({ email })
        .select("email status active consentStatus suppressionReason bounceType topics")
        .lean(),
    ]);

    if (!user) {
      return NextResponse.json({
        authenticated: false,
        subscribed: false,
        decided: true,
        promptKind: "none",
      });
    }

    const u = user as Record<string, unknown>;
    const state = computeMemberNewsletterState(
      {
        roles: (u.roles as string[] | undefined) || [],
        emailVerified: u.emailVerified as boolean | undefined,
        newsletterSignupSource: u.newsletterSignupSource as string | undefined,
        newsletterOnboardingVersion: u.newsletterOnboardingVersion as number | undefined,
        newsletterPromptPresentedAt: u.newsletterPromptPresentedAt as Date | null | undefined,
        newsletterPromptDismissedAt: u.newsletterPromptDismissedAt as Date | null | undefined,
        newsletterPromptDecision: u.newsletterPromptDecision as string | undefined,
      },
      (sub as (SubscriberLike & { suppressionReason?: string | null }) | null) || null,
    );

    return NextResponse.json({
      authenticated: true,
      subscribed: state.subscribed,
      status: state.status,
      exclusionReason: state.exclusionReason,
      promptKind: state.promptKind,
      requiresConfirmationLink: state.requiresConfirmationLink,
      isAdmin: state.isAdmin,
      emailVerified: state.emailVerified,
      decided: state.decided,
      topics: Array.isArray((sub as { topics?: string[] } | null)?.topics)
        ? (sub as { topics: string[] }).topics
        : [...DEFAULT_SUBSCRIBER_TOPICS],
      availableTopics: NEWSLETTER_TOPICS,
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to check newsletter status" },
      { status: 500 },
    );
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
    const allowedActions = new Set([
      "mark_presented",
      "dismiss",
      "no_thanks",
      "subscribe",
      "send_confirmation",
      "resend_confirmation",
      "update_topics",
      "unsubscribe",
    ]);
    if (!allowedActions.has(action)) {
      return NextResponse.json(
        { error: "Invalid newsletter action." },
        { status: 400 },
      );
    }

    await dbConnect();
    const now = new Date();

    const user = await User.findOne({ email })
      .select(
        "_id roles emailVerified newsletterPromptPresentedAt newsletterPromptDismissedAt newsletterPromptDecision",
      )
      .lean();
    if (!user) {
      return NextResponse.json({ error: "Account not found." }, { status: 404 });
    }
    const u = user as {
      _id: unknown;
      roles?: string[];
      emailVerified?: boolean;
      newsletterPromptPresentedAt?: Date | null;
      newsletterPromptDecision?: string;
    };

    // --- Prompt presentation tracking (NEVER touches Subscriber) ---
    if (action === "mark_presented") {
      if (!u.newsletterPromptPresentedAt) {
        await User.updateOne(
          { _id: u._id, newsletterPromptPresentedAt: null },
          {
            $set: {
              newsletterPromptPresentedAt: now,
              ...(u.newsletterPromptDecision ? {} : { newsletterPromptDecision: "presented" }),
            },
          },
        );
      }
      return NextResponse.json({ success: true });
    }

    // --- Cross-device dismissal / No thanks (NEVER unsubscribes or revokes existing consent!) ---
    if (action === "dismiss" || action === "no_thanks") {
      await User.updateOne(
        { _id: u._id },
        {
          $set: {
            newsletterPromptDismissedAt: now,
            newsletterPromptDecision: action === "no_thanks" ? "no_thanks" : "dismissed",
          },
        },
      );
      return NextResponse.json({
        success: true,
        decided: true,
        message: "Preference saved. You can update your newsletter settings anytime in your profile.",
      });
    }

    const existing = await Subscriber.findOne({ email });

    // --- Global unsubscribe ---
    if (action === "unsubscribe") {
      if (existing) {
        const cur = String(existing.status || "").toLowerCase();
        existing.active = false;
        existing.unsubscribedAt = existing.unsubscribedAt || now;
        existing.confirmTokenHash = null;
        existing.confirmTokenExpiresAt = null;
        if (cur !== "complained" && cur !== "bounced") {
          existing.status = "unsubscribed";
          existing.suppressionReason = existing.suppressionReason || "user_unsubscribed";
        }
        await existing.save();
      }
      return NextResponse.json({
        success: true,
        subscribed: false,
        status: existing?.status || "unsubscribed",
        message: "You have been unsubscribed from CSwithBS newsletters.",
      });
    }

    // --- Topic updates (cannot reactivate opted-out or suppressed records) ---
    if (action === "update_topics") {
      if (!existing) {
        return NextResponse.json(
          { error: "Subscribe first before updating topic preferences." },
          { status: 404 },
        );
      }
      const cur = String(existing.status || "").toLowerCase();
      if (["unsubscribed", "bounced", "complained", "suppressed"].includes(cur)) {
        return NextResponse.json(
          { error: "Cannot update topics while unsubscribed or suppressed." },
          { status: 409 },
        );
      }
      const nextTopics = sanitizeTopics(body?.topics);
      existing.topics = nextTopics;
      await existing.save();
      return NextResponse.json({
        success: true,
        topics: nextTopics,
        message: "Topic preferences saved.",
      });
    }

    // --- Subscribe / Send or resend confirmation link ---
    const emailVerified = u.emailVerified === true;
    const requestedTopics = sanitizeTopics(body?.topics);
    const topics =
      requestedTopics.length > 0 ? requestedTopics : [...DEFAULT_SUBSCRIBER_TOPICS];
    const wantsResubscribe = action === "send_confirmation" && body?.resubscribe === true;

    // Never override hard bounces, complaints, or administrative suppression
    if (existing) {
      const cur = String(existing.status || "").toLowerCase();
      const reason = String(existing.suppressionReason || "");
      if (
        ["bounced", "complained", "suppressed"].includes(cur) ||
        reason === "complaint" ||
        reason === "hard_bounce" ||
        reason === "admin_suppressed" ||
        existing.bounceType === "hard"
      ) {
        return NextResponse.json(
          {
            error:
              "This email address is currently suppressed and cannot be subscribed automatically.",
          },
          { status: 409 },
        );
      }
    }

    // Unverified ownership, explicit resend, OR resubscribing from an unsubscribed record
    // MUST send a double opt-in confirmation link (server-enforced regardless of client flags!)
    const isExistingUnsubscribed =
      Boolean(existing) && String(existing?.status || "").toLowerCase() === "unsubscribed";
    if (isExistingUnsubscribed && !wantsResubscribe) {
      return NextResponse.json(
        { error: "Please choose Resubscribe in your newsletter preferences." },
        { status: 409 },
      );
    }
    if (
      !emailVerified ||
      action === "send_confirmation" ||
      action === "resend_confirmation" ||
      wantsResubscribe ||
      (existing?.status === "pending" && existing.unsubscribedAt)
    ) {
      const rl = await checkSharedRateLimit(`nl-member-confirm:${String(u._id)}`, 5, 15 * 60 * 1000);
      if (!rl.allowed) {
        return NextResponse.json(
          { error: "Please wait a few minutes before requesting another confirmation email." },
          { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
        );
      }

      const confirmResult = await requestNewsletterConfirmation({
        email,
        source: "authenticated_member",
        consentSource: action === "resend_confirmation" ? "profile_resend" : "authenticated_prompt",
        evidenceTag: `member_confirm_request:${action}`,
        topics: requestedTopics.length ? requestedTopics : undefined,
        expectedUpdatedAt: existing?.updatedAt ?? null,
        allowResubscribeFromUnsubscribed: wantsResubscribe && isExistingUnsubscribed,
      });

      if (confirmResult.reason === "recent_request") {
        return NextResponse.json(
          { error: "Please wait 30 seconds before requesting another confirmation link." },
          { status: 429 },
        );
      }
      if (confirmResult.reason === "state_changed" ||
          confirmResult.reason === "unsubscribed_requires_explicit") {
        return NextResponse.json(
          { error: "Your newsletter preferences changed. Please refresh before trying again." },
          { status: 409 },
        );
      }
      if (confirmResult.reason === "blocked_suppression") {
        return NextResponse.json(
          { error: "This email address is currently suppressed." },
          { status: 409 },
        );
      }
      if (confirmResult.reason === "already_confirmed") {
        return NextResponse.json({
          success: true,
          subscribed: true,
          status: "confirmed",
          confirmationSent: false,
          message: "Your subscription is already confirmed.",
        });
      }

      await User.updateOne(
        { _id: u._id },
        {
          $set: {
            newsletterPromptDismissedAt: now,
            newsletterPromptDecision: "confirmation_requested",
          },
        },
      );

      return NextResponse.json({
        success: true,
        subscribed: false,
        pending: true,
        status: "pending",
        confirmationSent: confirmResult.sent,
        confirmationStatus: confirmResult.reason,
        message: confirmResult.sent
          ? "Confirmation link sent! Please check your inbox and click the link to finish subscribing."
          : "Your request is saved, but we couldn't send the confirmation email right now. You can retry from your profile.",
      });
    }

    // Verified email ownership + explicit user click -> subscribe atomically!
    // NEVER supersedes an intervening unsubscribe, bounce, complaint, or admin suppression.
    // Safely clear ONLY obsolete `legacy_import_review` marker; preserve all real suppressions.
    if (existing) {
      const repairSet = buildSafeConsentRepairSet(existing.suppressionReason);
      const updated = await Subscriber.findOneAndUpdate(
        {
          _id: existing._id,
          updatedAt: existing.updatedAt ?? null,
          status: { $nin: ["bounced", "complained", "suppressed", "unsubscribed"] },
          suppressionReason: { $nin: ["complaint", "hard_bounce", "admin_suppressed"] },
          bounceType: { $ne: "hard" },
        },
        {
          $set: {
            status: "confirmed",
            active: true,
            consentStatus: "explicit",
            consentSource: "authenticated_prompt",
            consentEvidence: `verified_member_opt_in@${now.toISOString()}`,
            confirmedAt: now,
            confirmTokenHash: null,
            confirmTokenExpiresAt: null,
            topics:
              Array.isArray(body?.topics) && requestedTopics.length > 0
                ? requestedTopics
                : Array.isArray(existing.topics) && existing.topics.length > 0
                  ? existing.topics
                  : topics,
            ...repairSet,
          },
        },
        { returnDocument: "after" },
      ).lean();

      if (!updated) {
        return NextResponse.json(
          {
            error:
              "Your subscription status changed concurrently (unsubscribed or suppressed). Please reload your preferences before continuing.",
          },
          { status: 409 },
        );
      }
    } else {
      await Subscriber.create({
        email,
        source: "authenticated_member",
        active: true,
        status: "confirmed",
        topics,
        consentStatus: "explicit",
        consentSource: "authenticated_prompt",
        consentEvidence: `verified_member_opt_in@${now.toISOString()}`,
        consentRequestedAt: now,
        confirmedAt: now,
        tokenVersion: 1,
      });
    }

    await User.updateOne(
      { _id: u._id },
      {
        $set: {
          newsletterPromptDismissedAt: now,
          newsletterPromptDecision: "subscribed",
        },
      },
    );

    return NextResponse.json({
      success: true,
      subscribed: true,
      status: "confirmed",
      message: "Subscribed! You'll now receive CSwithBS updates and greetings.",
    });
  } catch {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
