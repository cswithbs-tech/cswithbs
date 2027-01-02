import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Post from "@/models/Post";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = await checkSharedRateLimit(`post-view:${ip}`, 30, 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Rate limit exceeded" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const body = await request.json().catch(() => ({}));
    const slug = typeof body?.slug === "string" ? body.slug.trim() : "";

    if (!slug) {
      return NextResponse.json({ error: "Slug required" }, { status: 400 });
    }

    await dbConnect();

    // Single atomic increment + projection (supports published & scheduled-live posts)
    const now = new Date();
    const updated = await Post.findOneAndUpdate(
      {
        slug,
        $or: [
          { status: "published" },
          { status: "scheduled", scheduledPublishDate: { $lte: now } },
        ],
      },
      { $inc: { views: 1 } },
      { returnDocument: "after", projection: { views: 1 }, timestamps: false },
    ).lean();

    if (!updated) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true, views: updated.views });
  } catch (error) {
    console.error("View count error:", error);
    return NextResponse.json(
      { error: "Failed to track view" },
      { status: 500 },
    );
  }
}
