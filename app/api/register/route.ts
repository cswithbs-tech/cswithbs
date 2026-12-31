import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import Subscriber from "@/models/Subscriber";
import bcrypt from "bcryptjs";
import Setting from "@/models/Setting";
import Notification from "@/models/Notification";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import { DEFAULT_SUBSCRIBER_TOPICS } from "@/lib/newsletter-config";
import { createConfirmationToken } from "@/lib/newsletter-tokens";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = await checkSharedRateLimit(`register:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many registration attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const body = await request.json().catch(() => ({}));
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 100) : "";
    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const newsletterOptIn = body?.newsletterOptIn === true;

    if (!name || !email || !password) {
      return NextResponse.json({ error: "Missing fields" }, { status: 400 });
    }

    if (!EMAIL_REGEX.test(email)) {
      return NextResponse.json(
        { error: "Please provide a valid email address." },
        { status: 400 },
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters long." },
        { status: 400 },
      );
    }

    await dbConnect();

    const regSetting = await Setting.findOne({ key: "registration_enabled" });
    if (regSetting && regSetting.value === false) {
      return NextResponse.json(
        { error: "Public registration is currently disabled" },
        { status: 403 },
      );
    }

    const existingUser = await User.findOne({ email }).select("_id").lean();
    if (existingUser) {
      return NextResponse.json(
        { error: "Email already in use" },
        { status: 409 },
      );
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = await User.create({
      name,
      email,
      password: hashedPassword,
      roles: ["USER"],
      emailVerified: false,
    });

    // Optional unchecked newsletter opt-in creates a PENDING record only (never auto-confirmed)
    if (newsletterOptIn) {
      try {
        const now = new Date();
        const { tokenHash, expiresAt } = createConfirmationToken();
        const existingSub = await Subscriber.findOne({ email }).lean();
        if (!existingSub) {
          await Subscriber.create({
            email,
            source: "registration",
            active: false,
            status: "pending",
            topics: [...DEFAULT_SUBSCRIBER_TOPICS],
            consentStatus: "none",
            consentSource: "registration_checkbox",
            consentEvidence: `signup_checkbox_checked@${now.toISOString()}`,
            consentRequestedAt: now,
            confirmTokenHash: tokenHash,
            confirmTokenExpiresAt: expiresAt,
            tokenVersion: 1,
          });
        }
      } catch (subErr) {
        // Registration must still succeed independently of newsletter record creation
        console.error("Optional newsletter opt-in record failed:", subErr);
      }
    }

    try {
      await Notification.create({
        type: "PERSONAL",
        recipient: newUser._id,
        title: "Welcome to CSwithBS! 🎉",
        message: `Hi ${name.split(" ")[0]}! We're thrilled to have you here. Explore our notes, subjects, and feel free to customize your profile.`,
        link: `/profile/${newUser._id}`,
      });
    } catch (notifError) {
      console.error("Failed to send welcome notification:", notifError);
    }

    return NextResponse.json(
      { message: "User created successfully", newsletterPending: newsletterOptIn },
      { status: 201 },
    );
  } catch (error) {
    console.error("POST /api/register failed:", error);
    return NextResponse.json(
      { error: "Registration failed. Please try again." },
      { status: 500 },
    );
  }
}
