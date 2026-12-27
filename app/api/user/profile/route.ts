import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isSafeUrl } from "@/lib/security";

function cleanStr(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== "string") return undefined;
  return val.trim().slice(0, maxLen);
}

function cleanOptionalUrl(val: unknown): string | undefined | null {
  if (val === undefined) return undefined;
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return isSafeUrl(trimmed) ? trimmed.slice(0, 500) : null;
}

function cleanOptionalHttpUrl(val: unknown): string | undefined | null {
  if (val === undefined) return undefined;
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return "";
  if (!isSafeUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return trimmed.slice(0, 500);
  } catch {
    return null;
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!session || !userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const updateData: Record<string, unknown> = {};

    const name = cleanStr(body?.name, 100);
    if (name) updateData.name = name;

    const textFields: Array<[string, number]> = [
      ["bio", 600],
      ["articleSignature", 300],
      ["title", 120],
      ["qualification", 160],
      ["occupation", 120],
      ["degree", 160],
      ["university", 160],
      ["semester", 60],
      ["year", 40],
      ["location", 120],
    ];
    for (const [key, max] of textFields) {
      const cleaned = cleanStr(body?.[key], max);
      if (cleaned !== undefined) updateData[key] = cleaned;
    }

    const safeImage = cleanOptionalUrl(body?.image);
    if (safeImage === null) {
      return NextResponse.json({ error: "Invalid profile image URL." }, { status: 400 });
    }
    if (safeImage) updateData.image = safeImage;

    const safeBanner = cleanOptionalUrl(body?.bannerImage);
    if (safeBanner === null) {
      return NextResponse.json({ error: "Invalid banner image URL." }, { status: 400 });
    }
    if (safeBanner !== undefined) updateData.bannerImage = safeBanner;

    if (body?.socialLinks && typeof body.socialLinks === "object" && !Array.isArray(body.socialLinks)) {
      const rawLinks = body.socialLinks as Record<string, unknown>;
      for (const k of ["twitter", "linkedin", "github", "facebook", "website"]) {
        if (Object.prototype.hasOwnProperty.call(rawLinks, k) && rawLinks[k] !== undefined) {
          const cleaned = cleanOptionalHttpUrl(rawLinks[k]);
          if (cleaned === null) {
            return NextResponse.json(
              { error: `Invalid ${k} URL. Only http(s) links are allowed.` },
              { status: 400 },
            );
          }
          updateData[`socialLinks.${k}`] = cleaned || "";
        }
      }
    }

    await dbConnect();
    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateData },
      { new: true },
    ).select("-password");

    return NextResponse.json({ message: "Profile updated", user: updatedUser });
  } catch (error) {
    console.error("PATCH /api/user/profile failed:", error);
    return NextResponse.json(
      { error: "Failed to update profile" },
      { status: 500 },
    );
  }
}
