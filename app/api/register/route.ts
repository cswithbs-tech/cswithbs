import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import bcrypt from "bcryptjs";
import Setting from "@/models/Setting";
import Notification from "@/models/Notification";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import { DEFAULT_SUBSCRIBER_TOPICS } from "@/lib/newsletter-config";
import { requestNewsletterConfirmation } from "@/lib/newsletter-confirmation";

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
      newsletterSignupSource: "credentials",
      newsletterOnboardingVersion: 1,
    });

    // Optional unchecked newsletter opt-in sends a single confirmation email via shared service.
    // Never auto-confirmed; account creation succeeds independently of email delivery.
    let newsletterConfirmationStatus: string = "not_requested";
    if (newsletterOptIn) {
      try {
        const confirmResult = await requestNewsletterConfirmation({
          email,
          source: "registration",
          consentSource: "registration_checkbox",
          evidenceTag: "signup_checkbox_checked",
          topics: [...DEFAULT_SUBSCRIBER_TOPICS],
          allowResubscribeFromUnsubscribed: false,
        });
        // Only distinguish delivery failures. Never return an address's consent history.
        newsletterConfirmationStatus = ["disabled", "preview", "no_provider", "provider_error"]
          .includes(confirmResult.reason) ? "provider_error" : "requested";
      } catch {
        newsletterConfirmationStatus = "provider_error";
        console.error("Optional newsletter confirmation request failed");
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
      {
        message: "User created successfully",
        newsletterConfirmationStatus,
      },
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
