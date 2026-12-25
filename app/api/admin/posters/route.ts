import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import dbConnect from "@/lib/db";
import Poster from "@/models/Poster";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isAdmin } from "@/lib/authz";
import { isSafeUrl, pickAllowedFields } from "@/lib/security";

const POSTER_FIELDS = [
  "title",
  "subtitle",
  "description",
  "imageUrl",
  "mobileImageUrl",
  "linkUrl",
  "ctaText",
  "isActive",
  "targetAudience",
  "startDate",
  "endDate",
  "showCloseButton",
  "aspectRatio",
] as const;

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();
    const posters = await Poster.find().sort({ createdAt: -1 }).lean();
    return NextResponse.json(posters);
  } catch (error) {
    console.error("GET /api/admin/posters failed:", error);
    return NextResponse.json({ error: "Failed to load posters" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const rawBody = await req.json().catch(() => ({}));
    const data = pickAllowedFields<Record<string, unknown>>(rawBody, POSTER_FIELDS);

    for (const urlField of ["imageUrl", "mobileImageUrl", "linkUrl"]) {
      if (data[urlField] && !isSafeUrl(data[urlField])) {
        return NextResponse.json(
          { error: `Invalid ${urlField}. Only http(s) or relative URLs are allowed.` },
          { status: 400 },
        );
      }
    }

    await dbConnect();
    const newPoster = await Poster.create(data);
    revalidatePath("/api/posters/active");
    return NextResponse.json(newPoster, { status: 201 });
  } catch (error) {
    console.error("POST /api/admin/posters failed:", error);
    return NextResponse.json({ error: "Failed to create poster" }, { status: 500 });
  }
}
