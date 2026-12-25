import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Chapter from "@/models/Chapter";
import Note from "@/models/Note";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { pickAllowedFields } from "@/lib/security";
import { revalidatePath } from "next/cache";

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
    const rawBody = await request.json();
    const body = pickAllowedFields<Record<string, any>>(rawBody, [
      "name", "slug", "subject", "order", "description", "resources"
    ]);
    await dbConnect();

    // Check if updating name, then update slug as well
    if (body.name) {
       body.slug = body.name
        .toLowerCase()
        .trim()
        .replace(/[^\w\s-]/g, "")
        .replace(/[\s_-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    }

    const chapter = await Chapter.findByIdAndUpdate(id, body, { new: true })
        .populate("subject", "name slug")
        .lean();

    if (!chapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    revalidatePath("/courses");
    if ((chapter as any)?.subject?.slug) {
      revalidatePath(`/courses/${(chapter as any).subject.slug}`, "layout");
    }

    return NextResponse.json(chapter);
  } catch (error: any) {
    if (error.code === 11000) {
      return NextResponse.json({ error: "Slug must be unique" }, { status: 409 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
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
    await dbConnect();

    // Check if any notes belong to this chapter before deleting
    const notesUsingChapter = await Note.countDocuments({ chapter: id });
    if (notesUsingChapter > 0) {
        return NextResponse.json({ error: `Cannot delete chapter because ${notesUsingChapter} notes are assigned to it.` }, { status: 400 });
    }

    const chapter = await Chapter.findByIdAndDelete(id);
    if (!chapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    revalidatePath("/courses");

    return NextResponse.json({ message: "Chapter deleted successfully" });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
