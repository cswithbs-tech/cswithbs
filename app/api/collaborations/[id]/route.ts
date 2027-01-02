import mongoose from "mongoose";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Collaboration from "@/models/Collaboration";
import User from "@/models/User";
import { pickAllowedFields } from "@/lib/security";
import { revalidateResearchCaches } from "@/lib/cache-invalidation";
import { isAdmin } from "@/lib/authz";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  try {
    const params = await props.params;
    if (!mongoose.Types.ObjectId.isValid(params.id)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await dbConnect();
    const collab = await Collaboration.findById(params.id).lean();
    if (!collab) return NextResponse.json({ error: "Not found" }, { status: 404 });

    if ((collab as any).status !== "published") {
      const session = await getServerSession(authOptions);
      if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }

    return NextResponse.json(collab, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Error fetching collaboration" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  try {
    const params = await props.params;
    if (!mongoose.Types.ObjectId.isValid(params.id)) {
      return NextResponse.json({ error: "Invalid collaboration ID" }, { status: 400 });
    }
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !session.user.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const currentUser = await User.findOne({ email: session.user.email });
    if (!currentUser || (!currentUser.roles.includes("ADMIN") && !currentUser.roles.includes("SUPER_ADMIN"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const rawBody = await req.json();
    const body = pickAllowedFields<Record<string, any>>(rawBody, [
      "title", "slug", "type", "abstract", "image",
      "student", "coAuthors", "event", "mentor", "status", "isFeatured"
    ]);
    if (body.status !== undefined && body.status !== "draft" && body.status !== "published") {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    const existing = await Collaboration.findById(params.id).select("slug").lean();
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const updated = await Collaboration.findByIdAndUpdate(params.id, body, { returnDocument: "after" });
    
    if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
    revalidateResearchCaches({
      slugs: [(existing as { slug?: string }).slug, updated.slug],
    });
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Error updating collaboration" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  try {
    const params = await props.params;
    if (!mongoose.Types.ObjectId.isValid(params.id)) {
      return NextResponse.json({ error: "Invalid collaboration ID" }, { status: 400 });
    }
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !session.user.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const currentUser = await User.findOne({ email: session.user.email });
    if (!currentUser || (!currentUser.roles.includes("ADMIN") && !currentUser.roles.includes("SUPER_ADMIN"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const deleted = await Collaboration.findByIdAndDelete(params.id);
    if (!deleted) return NextResponse.json({ error: "Not found" }, { status: 404 });
    revalidateResearchCaches({ slugs: [deleted.slug] });
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Error deleting collaboration" }, { status: 500 });
  }
}
