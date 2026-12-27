import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Setting from "@/models/Setting";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { revalidatePath, revalidateTag } from "next/cache";
import { parseProPriceToPaise } from "@/lib/pro-settings";
import { isSafeUrl } from "@/lib/security";

export const dynamic = "force-dynamic";

interface SessionUser {
  name?: string | null;
  email?: string | null;
  roles?: string[] | string;
}

const SENSITIVE_PAYMENT_KEYS = new Set([
  "payments_enabled",
  "pro_price_label",
  "pro_original_price_label",
  "pro_billing_note",
  "pro_upi_enabled",
  "pro_upi_id",
  "pro_upi_qr_url",
  "pro_whatsapp_enabled",
  "pro_whatsapp_number",
  "pro_whatsapp_message",
  "pro_razorpay_enabled",
  "pro_razorpay_url",
]);

const BOOLEAN_PAYMENT_KEYS = new Set([
  "payments_enabled",
  "pro_upi_enabled",
  "pro_whatsapp_enabled",
  "pro_razorpay_enabled",
]);

const ALLOWED_NON_PAYMENT_KEYS = new Set([
  "maintenance_mode",
  "announcement_active",
  "announcement_message",
  "comments_enabled",
  "auto_close_days",
  "registration_enabled",
  "public_indexing",
  "ga_measurement_id",
  "site_title",
  "site_tagline",
  "social_facebook",
  "social_twitter",
  "social_linkedin",
  "social_instagram",
  "admin_email",
  "posts_per_page",
  "home_quote_text",
  "home_quote_author",
  "home_quote_link",
  "general_notification_active",
  "general_notification",
  "general_notification_type",
  "general_notification_id",
]);

const SUPER_ADMIN_ONLY_KEYS = new Set([
  "maintenance_mode",
  "registration_enabled",
  "public_indexing",
]);

const BOOLEAN_SETTING_KEYS = new Set([
  "maintenance_mode",
  "announcement_active",
  "comments_enabled",
  "registration_enabled",
  "public_indexing",
  "general_notification_active",
]);

const SOCIAL_SETTING_KEYS = new Set([
  "social_facebook",
  "social_twitter",
  "social_linkedin",
  "social_instagram",
]);

const SOCIAL_HIDE_TOKENS = new Set(["disabled", "off", "hidden", "none"]);

const NOTIFICATION_TYPES = new Set(["info", "warning", "success", "error"]);

const STRING_MAX_LENGTHS: Record<string, number> = {
  site_title: 100,
  site_tagline: 300,
  announcement_message: 500,
  home_quote_text: 600,
  home_quote_author: 120,
  general_notification: 500,
  general_notification_id: 40,
};

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GA_ID_REGEX = /^G-[A-Z0-9]{4,20}$/i;

function isHttpOrHttpsUrl(value: string): boolean {
  if (!isSafeUrl(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function validateNonPaymentSetting(key: string, value: unknown): string | null {
  if (BOOLEAN_SETTING_KEYS.has(key)) {
    return typeof value === "boolean"
      ? null
      : `${key} must be a boolean value.`;
  }

  if (key === "auto_close_days" || key === "posts_per_page") {
    if (typeof value !== "string" && typeof value !== "number") {
      return `${key} must be an integer.`;
    }
    const str = String(value).trim();
    if (!/^\d+$/.test(str)) {
      return `${key} must be a non-negative integer.`;
    }
    const num = Number(str);
    if (key === "auto_close_days" && (num < 0 || num > 3650)) {
      return "auto_close_days must be between 0 and 3650.";
    }
    if (key === "posts_per_page" && (num < 1 || num > 100)) {
      return "posts_per_page must be between 1 and 100.";
    }
    return null;
  }

  if (typeof value !== "string") {
    return `${key} must be a string value.`;
  }

  const trimmed = value.trim();

  if (key === "general_notification_type") {
    return NOTIFICATION_TYPES.has(trimmed)
      ? null
      : "general_notification_type must be one of info, warning, success, or error.";
  }

  if (SOCIAL_SETTING_KEYS.has(key)) {
    if (!trimmed || SOCIAL_HIDE_TOKENS.has(trimmed.toLowerCase())) {
      return null;
    }
    if (trimmed.length > 300 || !isHttpOrHttpsUrl(trimmed)) {
      return `${key} must be a valid http(s) URL or 'disabled'.`;
    }
    return null;
  }

  if (key === "home_quote_link") {
    if (!trimmed) return null;
    if (
      trimmed.length > 500 ||
      trimmed.startsWith("/\\") ||
      /[\u0000-\u001f\u007f]/.test(trimmed) ||
      !isSafeUrl(trimmed)
    ) {
      return "home_quote_link must be a valid http(s) URL or relative path.";
    }
    return null;
  }

  if (key === "admin_email") {
    if (!trimmed) return null;
    if (trimmed.length > 160 || !BASIC_EMAIL_REGEX.test(trimmed)) {
      return "admin_email must be a valid email address.";
    }
    return null;
  }

  if (key === "ga_measurement_id") {
    if (!trimmed) return null;
    if (trimmed.length > 40 || !GA_ID_REGEX.test(trimmed)) {
      return "ga_measurement_id must match format G-XXXXXXXXXX.";
    }
    return null;
  }

  const maxLen = STRING_MAX_LENGTHS[key];
  if (maxLen !== undefined && trimmed.length > maxLen) {
    return `${key} is too long (max ${maxLen} characters).`;
  }

  return null;
}

const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$/;
const WHATSAPP_REGEX = /^\+?[0-9]{10,15}$/;
const ALLOWED_RAZORPAY_HOSTS = [
  "razorpay.com",
  "rzp.io",
  "razorpay.me",
];

function getNormalizedRoles(user?: SessionUser): string[] {
  if (!user?.roles) return [];
  const list = Array.isArray(user.roles) ? user.roles : [user.roles];
  return list.map((r) => String(r).toUpperCase());
}

function isAdmin(user?: SessionUser): boolean {
  const roles = getNormalizedRoles(user);
  return roles.includes("ADMIN") || roles.includes("SUPER_ADMIN");
}

function isSuperAdmin(user?: SessionUser): boolean {
  return getNormalizedRoles(user).includes("SUPER_ADMIN");
}

function validatePaymentSetting(key: string, value: unknown): string | null {
  if (BOOLEAN_PAYMENT_KEYS.has(key)) {
    return typeof value === "boolean"
      ? null
      : `${key} must be a boolean value.`;
  }

  if (typeof value !== "string") {
    return `${key} must be a string value.`;
  }

  const trimmed = value.trim();

  if (key === "pro_upi_id") {
    if (trimmed && !UPI_ID_REGEX.test(trimmed)) {
      return "Invalid UPI ID format (expected e.g. name@okaxis or merchant@upi).";
    }
    return null;
  }

  if (key === "pro_upi_qr_url") {
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") {
        return "QR Code URL must use HTTPS.";
      }
      const host = parsed.hostname.toLowerCase();
      if (host !== "res.cloudinary.com" && !host.endsWith(".cloudinary.com")) {
        return "QR Code URL must be hosted on Cloudinary.";
      }
      return null;
    } catch {
      return "Invalid QR Code URL.";
    }
  }

  if (key === "pro_razorpay_url") {
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") {
        return "Razorpay URL must use HTTPS.";
      }
      const host = parsed.hostname.toLowerCase();
      const allowed = ALLOWED_RAZORPAY_HOSTS.some(
        (d) => host === d || host.endsWith(`.${d}`),
      );
      if (!allowed) {
        return "Razorpay URL must belong to razorpay.com, razorpay.me, or rzp.io.";
      }
      return null;
    } catch {
      return "Invalid Razorpay URL.";
    }
  }

  if (key === "pro_whatsapp_number") {
    const cleaned = trimmed.replace(/[\s-]/g, "");
    if (cleaned && !WHATSAPP_REGEX.test(cleaned)) {
      return "WhatsApp number must contain 10–15 digits (optional leading +).";
    }
    return null;
  }

  if (key === "pro_price_label") {
    if (!trimmed || trimmed.length > 20) {
      return "Price label must be 1–20 characters.";
    }
    const paise = parseProPriceToPaise(trimmed);
    if (paise === null || paise < 100) {
      return "Price label must be a valid positive INR amount (e.g. ₹199 or ₹199.50).";
    }
    return null;
  }

  if (trimmed.length > 300) {
    return `${key} is too long (max 300 characters).`;
  }

  return null;
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as SessionUser | undefined;
    if (!session || !isAdmin(sessionUser)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();
    const settings = await Setting.find({});
    const formatted = settings.reduce<
      Record<string, { value: unknown; updatedBy?: string; updatedAt?: Date }>
    >((acc, curr) => {
      acc[curr.key] = {
        value: curr.value,
        updatedBy: curr.updatedBy,
        updatedAt: curr.updatedAt,
      };
      return acc;
    }, {});

    if (formatted.maintenance_mode === undefined) {
      formatted.maintenance_mode = { value: false };
    }
    if (formatted.payments_enabled === undefined) {
      formatted.payments_enabled = { value: false };
    }

    return NextResponse.json(formatted);
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch settings" },
      { status: 500 },
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as SessionUser | undefined;
    if (!session || !isAdmin(sessionUser)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 },
      );
    }
    const { key, value } = body as { key?: unknown; value?: unknown };

    if (!key || typeof key !== "string" || key.length > 80) {
      return NextResponse.json(
        { error: "A valid setting key is required." },
        { status: 400 },
      );
    }

    if (SENSITIVE_PAYMENT_KEYS.has(key)) {
      if (!isSuperAdmin(sessionUser)) {
        return NextResponse.json(
          { error: "Only a Super Admin can modify payment settings." },
          { status: 403 },
        );
      }

      const validationError = validatePaymentSetting(key, value);
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
    } else if (ALLOWED_NON_PAYMENT_KEYS.has(key)) {
      if (SUPER_ADMIN_ONLY_KEYS.has(key) && !isSuperAdmin(sessionUser)) {
        return NextResponse.json(
          { error: "Only a Super Admin can modify this setting." },
          { status: 403 },
        );
      }

      const validationError = validateNonPaymentSetting(key, value);
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
    } else {
      return NextResponse.json(
        { error: "Setting key is not allowed." },
        { status: 400 },
      );
    }

    await dbConnect();

    const updatedSetting = await Setting.findOneAndUpdate(
      { key },
      {
        value: typeof value === "string" ? value.trim() : value,
        updatedBy: sessionUser?.email || sessionUser?.name || "Admin",
      },
      { upsert: true, new: true },
    );

    // BUST CACHE
    revalidateTag("site-settings", { expire: 0 });
    revalidatePath("/", "layout");
    revalidatePath("/api/payments/config");
    revalidatePath("/pricing");
    revalidatePath("/courses");
    revalidatePath("/profile");
    revalidatePath("/sitemap.xml");
    revalidatePath("/admin", "layout");

    return NextResponse.json(updatedSetting);
  } catch (error) {
    console.error("Failed to update setting:", error);
    return NextResponse.json(
      { error: "Failed to update setting" },
      { status: 500 },
    );
  }
}
