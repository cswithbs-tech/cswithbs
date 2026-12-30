import mongoose from "mongoose";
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

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid toast ID" }, { status: 400 });
    }

    const rawBody = await req.json().catch(() => ({}));
    const data = pickAllowedFields<Record<string, unknown>>(rawBody, TOAST_FIELDS);
    if (data.linkUrl && !isSafeUrl(data.linkUrl)) {
      return NextResponse.json({ error: "Invalid linkUrl." }, { status: 400 });
    }

    await dbConnect();
    const updatedToast = await Toast.findByIdAndUpdate(id, data, { returnDocument: "after" });
    if (!updatedToast) {
      return NextResponse.json({ error: "Toast not found" }, { status: 404 });
    }

    revalidatePath("/api/toasts/active");
    return NextResponse.json(updatedToast);
  } catch (error) {
    console.error("PATCH /api/admin/toasts/[id] failed:", error);
    return NextResponse.json({ error: "Failed to update toast" }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid toast ID" }, { status: 400 });
    }

    await dbConnect();
    const deletedToast = await Toast.findByIdAndDelete(id);
    if (!deletedToast) {
      return NextResponse.json({ error: "Toast not found" }, { status: 404 });
    }

    revalidatePath("/api/toasts/active");
    return NextResponse.json({ message: "Toast deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/admin/toasts/[id] failed:", error);
    return NextResponse.json({ error: "Failed to delete toast" }, { status: 500 });
  }
}
