import mongoose from "mongoose";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Collaboration from "@/models/Collaboration";
import User from "@/models/User";
import { pickAllowedFields } from "@/lib/security";
import { revalidatePath } from "next/cache";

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
      const roles: string[] = Array.isArray((session?.user as any)?.roles) ? (session?.user as any).roles : [];
      const isStaff = roles.some((r) => ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r.toUpperCase()));
      if (!session || !isStaff) {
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
    const updated = await Collaboration.findByIdAndUpdate(params.id, body, { new: true });
    
    if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
    revalidatePath("/research");
    revalidatePath("/research/collaborations");
    revalidatePath(`/research/collaborations/${updated.slug}`);
    revalidatePath("/");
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
    revalidatePath("/research");
    revalidatePath("/research/collaborations");
    revalidatePath("/");
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Error deleting collaboration" }, { status: 500 });
  }
}
