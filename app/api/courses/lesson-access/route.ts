import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Note from "@/models/Note";
import "@/models/Subject";
import User from "@/models/User";
import {
  hasActiveProAccess,
  sanitizeResourcesForViewer,
} from "@/lib/pro-settings";
import { isSubjectPublished } from "@/lib/publication";

export const dynamic = "force-dynamic";

interface SessionUserClaims {
  id?: string;
  roles?: string[];
  isPremium?: boolean;
  isCourseRestricted?: boolean;
}

interface PopulatedSubject {
  status?: string;
  isRestricted?: boolean;
}

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json(
        { error: "Unauthorized", reason: "unauthenticated" },
        { status: 401, headers: PRIVATE_HEADERS },
      );
    }

    const { searchParams } = new URL(request.url);
    const noteId = searchParams.get("noteId");
    if (!noteId || !mongoose.Types.ObjectId.isValid(noteId)) {
      return NextResponse.json(
        { error: "Valid noteId is required", reason: "invalid_request" },
        { status: 400, headers: PRIVATE_HEADERS },
      );
    }

    await dbConnect();

    const user = session.user as SessionUserClaims;
    const dbUser = user.id
      ? await User.findById(user.id)
          .select("bookmarkedNotes isPremium roles isCourseRestricted premiumExpiryDate")
          .lean()
      : null;

    if (!dbUser) {
      return NextResponse.json(
        { error: "Unauthorized", reason: "unauthenticated" },
        { status: 401, headers: PRIVATE_HEADERS },
      );
    }

    const note = await Note.findById(noteId)
      .select("content contentJson resources status scheduledPublishDate subject level isRestricted isFreePreview author")
      .populate("subject", "status level isRestricted")
      .lean();

    if (!note) {
      return NextResponse.json(
        { error: "Note not found", reason: "not_found" },
        { status: 404, headers: PRIVATE_HEADERS },
      );
    }

    const roles = Array.isArray(dbUser.roles)
      ? dbUser.roles.map((r: string) => String(r).toUpperCase())
      : [];
    const isPrivileged = roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r),
    );
    const isPremiumUser = hasActiveProAccess({
      isPremium: dbUser.isPremium,
      roles,
      premiumExpiryDate: dbUser.premiumExpiryDate,
    });

    const subject = note.subject as PopulatedSubject | undefined;
    const isScheduledLive =
      note.status === "scheduled" &&
      note.scheduledPublishDate &&
      new Date(note.scheduledPublishDate) <= new Date();
    const isLive = note.status === "published" || isScheduledLive;

    const isAdminUser = roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN"].includes(r),
    );
    const isAuthorWriter =
      roles.includes("WRITER") &&
      Boolean(note.author && String(note.author) === String(dbUser._id));

    if ((!isLive || !isSubjectPublished(subject?.status)) && !isAdminUser && !isAuthorWriter) {
      return NextResponse.json(
        { error: "Note not found", reason: "not_found" },
        { status: 404, headers: PRIVATE_HEADERS },
      );
    }

    const bookmarkedNotes = (dbUser.bookmarkedNotes || []) as Array<{
      toString(): string;
    }>;
    const initialBookmarked = bookmarkedNotes.some(
      (id) => id.toString() === noteId,
    );

    if (dbUser.isCourseRestricted && !isPrivileged) {
      return NextResponse.json(
        {
          isLoggedIn: true,
          isPrivileged,
          isPremiumUser,
          isRestrictedForUser: true,
          reason: "account_restricted",
          initialBookmarked,
          content: "",
          contentJson: null,
          resources: [],
        },
        { headers: PRIVATE_HEADERS },
      );
    }

    const restrictedByContent =
      (Boolean(note.isRestricted) || Boolean(subject?.isRestricted)) &&
      !Boolean(note.isFreePreview);
    if (restrictedByContent && !isPremiumUser) {
      return NextResponse.json(
        {
          isLoggedIn: true,
          isPrivileged,
          isPremiumUser,
          isRestrictedForUser: true,
          reason: "pro_required",
          initialBookmarked,
          content: "",
          contentJson: null,
          resources: sanitizeResourcesForViewer(
            note.resources as Array<{ url?: string; isPremium?: boolean }>,
            false,
          ),
        },
        { headers: PRIVATE_HEADERS },
      );
    }

    const safeResources = sanitizeResourcesForViewer(
      note.resources as Array<{ url?: string; isPremium?: boolean }>,
      isPremiumUser,
    );

    return NextResponse.json(
      {
        isLoggedIn: true,
        isPrivileged,
        isPremiumUser,
        isRestrictedForUser: false,
        reason: "ok",
        initialBookmarked,
        content: note.content || "",
        contentJson: note.contentJson || null,
        resources: safeResources,
      },
      { headers: PRIVATE_HEADERS },
    );
  } catch (error) {
    console.error("Failed to fetch lesson access:", error);
    return NextResponse.json(
      { error: "Failed to load lesson", reason: "server_error" },
      { status: 500, headers: PRIVATE_HEADERS },
    );
  }
}
