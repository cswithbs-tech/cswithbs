import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";

export const dynamic = "force-dynamic";

const HEADER_PROJECTION = "name image roles";
const PROFILE_PROJECTION =
  "name email image roles isPremium premiumExpiryDate bio articleSignature title qualification occupation degree university semester year location bannerImage isCourseRestricted socialLinks password";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!session || !userId) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: PRIVATE_HEADERS },
      );
    }

    const { searchParams } = new URL(request.url);
    const scope = searchParams.get("scope");

    await dbConnect();

    // Minimal projection for background header sync (avoids loading large arrays & password hash)
    if (scope === "header") {
      const headerUser = await User.findById(userId)
        .select(HEADER_PROJECTION)
        .lean();
      if (!headerUser) {
        return NextResponse.json(
          { error: "User not found" },
          { status: 404, headers: PRIVATE_HEADERS },
        );
      }
      const u = headerUser as {
        _id: { toString(): string };
        name?: string;
        image?: string;
        roles?: string[];
      };
      return NextResponse.json(
        {
          id: u._id.toString(),
          name: u.name || "",
          image: u.image || "",
          roles: Array.isArray(u.roles) ? u.roles : ["USER"],
        },
        { headers: PRIVATE_HEADERS },
      );
    }

    const user = await User.findById(userId).select(PROFILE_PROJECTION).lean();
    if (!user) {
      return NextResponse.json(
        { error: "User not found" },
        { status: 404, headers: PRIVATE_HEADERS },
      );
    }

    const u = user as Record<string, unknown>;
    const hasPassword = Boolean(u.password);
    const { password: _removed, ...safeUser } = u;
    void _removed;

    return NextResponse.json(
      { ...safeUser, hasPassword },
      { headers: PRIVATE_HEADERS },
    );
  } catch (error) {
    console.error("GET /api/user/profile/me failed:", error);
    return NextResponse.json(
      { error: "Failed to load profile" },
      { status: 500, headers: PRIVATE_HEADERS },
    );
  }
}
