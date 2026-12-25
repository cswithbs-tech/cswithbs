import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import Chapter from "@/models/Chapter";
import "@/models/Subject";
import User from "@/models/User";
import { hasActiveProAccess } from "@/lib/pro-settings";
import { isSafeUrl } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!session || !userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const chapterId = searchParams.get("chapterId");
    const indexParam = searchParams.get("index");

    if (!chapterId || !mongoose.Types.ObjectId.isValid(chapterId)) {
      return NextResponse.json(
        { error: "Valid chapterId is required" },
        { status: 400 },
      );
    }

    await dbConnect();

    const dbUser = await User.findById(userId)
      .select("isPremium roles premiumExpiryDate isCourseRestricted")
      .lean();
    if (!dbUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const roles = Array.isArray(dbUser.roles)
      ? dbUser.roles.map((r: string) => String(r).toUpperCase())
      : [];
    const isPrivileged = roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r),
    );
    const canAccessPremium = hasActiveProAccess({
      isPremium: dbUser.isPremium,
      roles,
      premiumExpiryDate: dbUser.premiumExpiryDate,
    });

    if (dbUser.isCourseRestricted && !isPrivileged) {
      return NextResponse.json(
        { error: "Account is restricted from course resources." },
        { status: 403 },
      );
    }

    const chapter = await Chapter.findById(chapterId)
      .select("resources subject")
      .populate("subject", "status isRestricted")
      .lean();

    if (!chapter) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    const subjectDoc = chapter.subject as
      | { status?: string; isRestricted?: boolean }
      | undefined;
    if (subjectDoc?.status !== "published" && !isPrivileged) {
      return NextResponse.json({ error: "Chapter not found" }, { status: 404 });
    }

    if (subjectDoc?.isRestricted && !canAccessPremium) {
      return NextResponse.json(
        { error: "Lifetime PRO membership is required for this course's resources." },
        { status: 403 },
      );
    }

    const resources = Array.isArray(chapter.resources) ? chapter.resources : [];

    if (indexParam !== null) {
      const idx = Number.parseInt(indexParam, 10);
      if (!Number.isFinite(idx) || idx < 0 || idx >= resources.length) {
        return NextResponse.json({ error: "Resource not found" }, { status: 404 });
      }
      const item = resources[idx] as { title?: string; url?: string; isPremium?: boolean };
      if (item.isPremium && !canAccessPremium) {
        return NextResponse.json(
          { error: "Lifetime PRO membership is required for this resource." },
          { status: 403 },
        );
      }
      if (!item.url || !isSafeUrl(item.url)) {
        return NextResponse.json(
          { error: "Resource URL is unavailable." },
          { status: 404 },
        );
      }
      return NextResponse.json({ url: item.url, title: item.title || "Resource" });
    }

    const safeList = resources.map(
      (r: { title?: string; type?: string; url?: string; isPremium?: boolean }) => ({
        title: r.title || "",
        type: r.type || "PDF",
        isPremium: Boolean(r.isPremium),
        url:
          (!r.isPremium || canAccessPremium) && r.url && isSafeUrl(r.url)
            ? r.url
            : "",
      }),
    );

    return NextResponse.json({ canAccessPremium, resources: safeList });
  } catch (error) {
    console.error("Failed to fetch chapter resources:", error);
    return NextResponse.json(
      { error: "Failed to fetch chapter resources" },
      { status: 500 },
    );
  }
}
