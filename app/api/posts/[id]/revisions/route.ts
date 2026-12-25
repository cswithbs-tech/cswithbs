import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Post from "@/models/Post";
import PostRevision from "@/models/PostRevision";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isAdmin, isStaff } from "@/lib/authz";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; roles?: unknown; role?: unknown } | undefined;

    if (!session || !isStaff(user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid post ID" }, { status: 400 });
    }

    await dbConnect();

    // Non-admin writers may only view revision history for their own posts
    if (!isAdmin(user)) {
      const post = await Post.findById(id).select("author").lean();
      if (!post || String(post.author) !== String(user?.id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const revisions = await PostRevision.find({ postId: id })
      .sort({ createdAt: -1 })
      .populate("author", "name image")
      .limit(20)
      .lean();

    return NextResponse.json(revisions);
  } catch (error) {
    console.error("Failed to fetch post revisions:", error);
    return NextResponse.json(
      { error: "Failed to fetch revisions" },
      { status: 500 },
    );
  }
}
