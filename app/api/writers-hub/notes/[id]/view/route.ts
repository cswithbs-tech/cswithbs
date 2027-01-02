import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Note from "@/models/Note";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ip = getClientIp(request);
    const rl = await checkSharedRateLimit(`note-view:${ip}`, 30, 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Rate limit exceeded" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid note ID" }, { status: 400 });
    }

    await dbConnect();

    const now = new Date();
    const note = await Note.findOneAndUpdate(
      {
        _id: id,
        $or: [
          { status: "published" },
          { status: "scheduled", scheduledPublishDate: { $lte: now } },
        ],
      },
      { $inc: { views: 1 } },
      { returnDocument: "after", projection: { views: 1 }, timestamps: false },
    ).lean();

    if (!note) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true, views: note.views });
  } catch (error) {
    console.error("Note view increment error:", error);
    return NextResponse.json(
      { error: "Failed to record note view" },
      { status: 500 },
    );
  }
}
