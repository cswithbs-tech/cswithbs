import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Setting from "@/models/Setting";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { revalidatePath, revalidateTag } from "next/cache";
import { parseProPriceToPaise } from "@/lib/pro-settings";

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

    const body = await req.json();
    const { key, value } = body ?? {};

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
    }

    await dbConnect();

    const updatedSetting = await Setting.findOneAndUpdate(
      { key },
      {
        value:
          typeof value === "string" && SENSITIVE_PAYMENT_KEYS.has(key)
            ? value.trim()
            : value,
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
