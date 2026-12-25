import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import dbConnect from "@/lib/db";
import Toast from "@/models/Toast";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isAdmin } from "@/lib/authz";
import { isSafeUrl, pickAllowedFields } from "@/lib/security";

const TOAST_FIELDS = [
  "title",
  "message",
  "type",
  "linkUrl",
  "ctaText",
  "isActive",
  "targetAudience",
  "position",
  "duration",
  "theme",
] as const;

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();
    const toasts = await Toast.find().sort({ createdAt: -1 }).lean();
    return NextResponse.json(toasts);
  } catch (error) {
    console.error("GET /api/admin/toasts failed:", error);
    return NextResponse.json({ error: "Failed to load toasts" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const rawBody = await req.json().catch(() => ({}));
    const data = pickAllowedFields<Record<string, unknown>>(rawBody, TOAST_FIELDS);
    if (data.linkUrl && !isSafeUrl(data.linkUrl)) {
      return NextResponse.json({ error: "Invalid linkUrl." }, { status: 400 });
    }

    await dbConnect();
    const newToast = await Toast.create(data);
    revalidatePath("/api/toasts/active");
    return NextResponse.json(newToast, { status: 201 });
  } catch (error) {
    console.error("POST /api/admin/toasts failed:", error);
    return NextResponse.json({ error: "Failed to create toast" }, { status: 500 });
  }
}
