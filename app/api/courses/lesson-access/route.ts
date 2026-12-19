import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Note from "@/models/Note";
import "@/models/Subject";
import User from "@/models/User";

interface SessionUserClaims {
  id?: string;
  roles?: string[];
  isPremium?: boolean;
  isCourseRestricted?: boolean;
}

interface PopulatedSubject {
  status?: string;
}

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const noteId = searchParams.get("noteId");
    if (!noteId) {
      return NextResponse.json({ error: "noteId is required" }, { status: 400 });
    }

    await dbConnect();

    const note = await Note.findById(noteId)
      .select("content contentJson resources status scheduledPublishDate subject level isRestricted")
      .populate("subject", "status level isRestricted")
      .lean();

    if (!note) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    const user = session.user as SessionUserClaims;
    const roles = Array.isArray(user.roles) ? user.roles : [];
    const isPrivileged = roles.some((r) =>
      ["ADMIN", "SUPER_ADMIN", "WRITER", "EDITOR"].includes(String(r).toUpperCase())
    );
    const isPremiumUser = Boolean(user.isPremium) || isPrivileged;

    const subject = note.subject as PopulatedSubject | undefined;
    const isScheduledLive =
      note.status === "scheduled" &&
      note.scheduledPublishDate &&
      new Date(note.scheduledPublishDate) <= new Date();
    const isLive = note.status === "published" || isScheduledLive;

    if ((!isLive || subject?.status === "draft") && !isPrivileged) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    const dbUser = user.id
      ? await User.findById(user.id).select("bookmarkedNotes").lean()
      : null;
    const bookmarkedNotes = (dbUser?.bookmarkedNotes || []) as Array<{ toString(): string }>;
    const initialBookmarked = bookmarkedNotes.some((id) => id.toString() === noteId);

    if (user.isCourseRestricted && !isPrivileged) {
      return NextResponse.json({
        isLoggedIn: true,
        isPrivileged,
        isPremiumUser,
        isRestrictedForUser: true,
        initialBookmarked,
        content: "",
        contentJson: null,
        resources: [],
      });
    }

    return NextResponse.json({
      isLoggedIn: true,
      isPrivileged,
      isPremiumUser,
      isRestrictedForUser: false,
      initialBookmarked,
      content: note.content || "",
      contentJson: note.contentJson || null,
      resources: note.resources || [],
    });
  } catch (error) {
    console.error("Failed to fetch lesson access:", error);
    return NextResponse.json({ error: "Failed to load lesson" }, { status: 500 });
  }
}
