import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import { getPaymentReferenceCode, hasActiveProAccess } from "@/lib/pro-settings";
import "@/models/User";

export const dynamic = "force-dynamic";

function isAdminSession(session: { user?: { roles?: string[] } } | null): boolean {
  const roles = session?.user?.roles;
  if (!Array.isArray(roles)) return false;
  return roles.some((r) => ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"].includes(r));
}

export async function GET(req: Request) {
  try {
    const session = (await getServerSession(authOptions)) as {
      user?: { roles?: string[] };
    } | null;
    if (!session || !isAdminSession(session)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const statusFilter = searchParams.get("status");

    await dbConnect();

    const query: Record<string, string> = {};
    if (statusFilter && ["pending", "approved", "rejected"].includes(statusFilter)) {
      query.status = statusFilter;
    }

    const [requests, pendingCount, approvedCount, rejectedCount] = await Promise.all([
      PaymentRequest.find(query)
        .populate("user", "name email image isPremium roles")
        .sort({ createdAt: -1 })
        .limit(200)
        .lean(),
      PaymentRequest.countDocuments({ status: "pending" }),
      PaymentRequest.countDocuments({ status: "approved" }),
      PaymentRequest.countDocuments({ status: "rejected" }),
    ]);

    const serialized = requests.map((item) => {
      const userObj = item.user as unknown as {
        _id?: { toString(): string };
        name?: string;
        email?: string;
        image?: string;
        isPremium?: boolean;
        roles?: string[];
      } | null;

      return {
        _id: String(item._id),
        method: item.method,
        amountLabel: item.amountLabel,
        utrNumber: item.utrNumber,
        referenceCode:
          item.referenceCode ||
          (userObj?._id
            ? getPaymentReferenceCode(userObj._id.toString())
            : ""),
        screenshotUrl: item.screenshotUrl || "",
        note: item.note || "",
        status: item.status,
        adminNote: item.adminNote || "",
        reviewedBy: item.reviewedBy || "",
        reviewedAt: item.reviewedAt ? new Date(item.reviewedAt).toISOString() : null,
        createdAt: item.createdAt ? new Date(item.createdAt).toISOString() : null,
        user: userObj
          ? {
              _id: userObj._id ? userObj._id.toString() : "",
              name: userObj.name || "Unknown User",
              email: userObj.email || "",
              image: userObj.image || "",
              isPremium: hasActiveProAccess({
                isPremium: userObj.isPremium,
                roles: userObj.roles,
              }),
            }
          : null,
      };
    });

    return NextResponse.json({
      requests: serialized,
      counts: {
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
      },
    });
  } catch (error) {
    console.error("Failed to fetch admin payment requests:", error);
    return NextResponse.json(
      { error: "Failed to fetch payment requests" },
      { status: 500 },
    );
  }
}
