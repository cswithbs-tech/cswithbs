import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import dbConnect from "@/lib/db";
import Poster from "@/models/Poster";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isAdmin } from "@/lib/authz";
import { isSafeUrl, pickAllowedFields } from "@/lib/security";

const POSTER_FIELDS = [
  "title",
  "subtitle",
  "description",
  "imageUrl",
  "mobileImageUrl",
  "linkUrl",
  "ctaText",
  "isActive",
  "targetAudience",
  "startDate",
  "endDate",
  "showCloseButton",
  "aspectRatio",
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
      return NextResponse.json({ error: "Invalid poster ID" }, { status: 400 });
    }

    const rawBody = await req.json().catch(() => ({}));
    const data = pickAllowedFields<Record<string, unknown>>(rawBody, POSTER_FIELDS);

    for (const urlField of ["imageUrl", "mobileImageUrl", "linkUrl"]) {
      if (data[urlField] && !isSafeUrl(data[urlField])) {
        return NextResponse.json(
          { error: `Invalid ${urlField}. Only http(s) or relative URLs are allowed.` },
          { status: 400 },
        );
      }
    }

    await dbConnect();
    const updatedPoster = await Poster.findByIdAndUpdate(id, data, { returnDocument: "after" });
    if (!updatedPoster) {
      return NextResponse.json({ error: "Poster not found" }, { status: 404 });
    }

    revalidatePath("/api/posters/active");
    return NextResponse.json(updatedPoster);
  } catch (error) {
    console.error("PATCH /api/admin/posters/[id] failed:", error);
    return NextResponse.json({ error: "Failed to update poster" }, { status: 500 });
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
      return NextResponse.json({ error: "Invalid poster ID" }, { status: 400 });
    }

    await dbConnect();
    const deletedPoster = await Poster.findByIdAndDelete(id);
    if (!deletedPoster) {
      return NextResponse.json({ error: "Poster not found" }, { status: 404 });
    }

    revalidatePath("/api/posters/active");
    return NextResponse.json({ message: "Poster deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/admin/posters/[id] failed:", error);
    return NextResponse.json({ error: "Failed to delete poster" }, { status: 500 });
  }
}
