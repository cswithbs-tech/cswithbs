import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { isSuperAdmin } from "@/lib/authz";
import {
  isNewsletterSendingEnabled,
  isPreviewDeployment,
  normalizeEmail,
} from "@/lib/newsletter-config";
import { getNewsletterQuotaSummary } from "@/lib/newsletter-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();

    const [quota, adminUsers] = await Promise.all([
      getNewsletterQuotaSummary(),
      User.find(
        { roles: { $in: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] } },
        "name email roles",
      ).lean(),
    ]);

    const adminTeam = adminUsers
      .map((u) => {
        const x = u as { name?: string; email?: string; roles?: string[] };
        const email = normalizeEmail(x.email);
        const isSuper =
          Array.isArray(x.roles) &&
          x.roles.some((r) => String(r).toUpperCase() === "SUPER_ADMIN");
        return {
          name: x.name || "Admin Member",
          email,
          role: isSuper ? "SUPER_ADMIN" : "ADMIN",
        };
      })
      .filter((u) => Boolean(u.email));

    return NextResponse.json({
      ...quota,
      // Backward-compatible aliases for existing UI cards
      remainingToday: quota.safeCapacity,
      percentUsed: quota.percentDailyUsed,
      sendingEnabled: isNewsletterSendingEnabled(),
      isPreview: isPreviewDeployment(),
      adminTeam,
    });
  } catch (error) {
    console.error("Error fetching newsletter quota:", error);
    return NextResponse.json(
      { error: "Failed to fetch newsletter quota" },
      { status: 500 },
    );
  }
}
