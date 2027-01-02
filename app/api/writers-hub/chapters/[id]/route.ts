import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Chapter from "@/models/Chapter";
import Note from "@/models/Note";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { pickAllowedFields } from "@/lib/security";
import { revalidateCourseCaches } from "@/lib/cache-invalidation";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as any;
    const roles = Array.isArray(user?.roles) ? user.roles : (user?.roles ? [user.roles] : []);
    const isStaff = roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(String(r).toUpperCase())
    );
    if (!session || !isStaff) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();
    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid chapter ID" }, { status: 400 });
    }
    const chapter = await Chapter.findById(id).populate("subject", "name slug").lean();
    if (!chapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }
    return NextResponse.json(chapter);
  } catch {
    return NextResponse.json({ error: "Failed to fetch chapter" }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as any;
    const roles = Array.isArray(user?.roles) ? user.roles : (user?.roles ? [user.roles] : []);
    const isAuthorized = roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN"].includes(String(r).toUpperCase())
    );
    if (!session || !isAuthorized) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid chapter ID" }, { status: 400 });
    }
    const rawBody = await request.json();
    const body = pickAllowedFields<Record<string, any>>(rawBody, [
      "name", "slug", "subject", "order", "description", "resources"
    ]);
    await dbConnect();

    // Only update slug when explicitly supplied — never silently break existing URLs on rename
    if (typeof body.slug === "string" && body.slug.trim()) {
      body.slug = body.slug
        .toLowerCase()
        .trim()
        .replace(/[^\w\s-]/g, "")
        .replace(/[\s_-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    } else {
      delete body.slug;
    }

    const existingChapter = await Chapter.findById(id)
      .populate("subject", "slug")
      .lean();
    if (!existingChapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    const chapter = await Chapter.findByIdAndUpdate(id, body, { returnDocument: "after" })
        .populate("subject", "name slug")
        .lean();

    if (!chapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    revalidateCourseCaches({
      subjectSlugs: [
        (existingChapter as { subject?: { slug?: string } }).subject?.slug,
        (chapter as { subject?: { slug?: string } }).subject?.slug,
      ],
    });

    return NextResponse.json(chapter);
  } catch (error: any) {
    if (error.code === 11000) {
      return NextResponse.json({ error: "Slug must be unique" }, { status: 409 });
    }
    console.error("PATCH /api/writers-hub/chapters/[id] failed:", error);
    return NextResponse.json({ error: "Failed to update chapter" }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as any;
    const roles = Array.isArray(user?.roles) ? user.roles : (user?.roles ? [user.roles] : []);
    const isAuthorized = roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN"].includes(String(r).toUpperCase())
    );
    if (!session || !isAuthorized) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid chapter ID" }, { status: 400 });
    }
    await dbConnect();

    // Check if any notes belong to this chapter before deleting
    const notesUsingChapter = await Note.countDocuments({ chapter: id });
    if (notesUsingChapter > 0) {
        return NextResponse.json({ error: `Cannot delete chapter because ${notesUsingChapter} notes are assigned to it.` }, { status: 400 });
    }

    const chapter = await Chapter.findByIdAndDelete(id).populate("subject", "slug").lean();
    if (!chapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    revalidateCourseCaches({
      subjectSlugs: [(chapter as { subject?: { slug?: string } }).subject?.slug],
    });

    return NextResponse.json({ message: "Chapter deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/writers-hub/chapters/[id] failed:", error);
    return NextResponse.json({ error: "Failed to delete chapter" }, { status: 500 });
  }
}
