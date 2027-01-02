import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import { hashOpaqueToken } from "@/lib/newsletter-tokens";

export async function GET() {
  return NextResponse.json(
    { error: "Method Not Allowed. Confirmation requires a POST request." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`subscribe-confirm:${ip}`, 20, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many confirmation attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawToken = typeof body?.token === "string" ? body.token.trim() : "";
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      return NextResponse.json(
        { error: "Invalid or missing confirmation token." },
        { status: 400 },
      );
    }

    await dbConnect();

    const tokenHash = hashOpaqueToken(rawToken);
    const now = new Date();

    // Atomic single-use token consumption; requires Mongoose 9 `updatePipeline: true` for aggregation $set.
    // Requires a current pending / legacy review request and NEVER overrides unsubscribe, bounces, complaints, or admin suppression.
    // Safely resolves ONLY the obsolete `legacy_import_review` marker on valid fresh consent.
    const updated = await Subscriber.findOneAndUpdate(
      {
        confirmTokenHash: tokenHash,
        confirmTokenExpiresAt: { $gt: now },
        status: { $nin: ["unsubscribed", "bounced", "complained", "suppressed", "confirmed"] },
        suppressionReason: { $nin: ["complaint", "hard_bounce", "admin_suppressed"] },
        bounceType: { $ne: "hard" },
        $or: [
          { status: "pending" },
          { consentStatus: "legacy_unverified" },
          { suppressionReason: "legacy_import_review" },
        ],
      },
      [
        {
          $set: {
            status: "confirmed",
            active: true,
            consentStatus: "double_opt_in",
            confirmedAt: now,
            confirmTokenHash: null,
            confirmTokenExpiresAt: null,
            suppressionReason: {
              $cond: [
                { $eq: ["$suppressionReason", "legacy_import_review"] },
                "",
                "$suppressionReason",
              ],
            },
          },
        },
      ],
      { returnDocument: "after", updatePipeline: true },
    ).lean();

    if (!updated) {
      return NextResponse.json(
        {
          error:
            "This confirmation link is invalid, expired, or has already been used. Please request a new confirmation email.",
        },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      message: "Your CSwithBS newsletter subscription is confirmed! You can manage your topics anytime.",
    });
  } catch {
    console.error("Subscription confirmation error");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
