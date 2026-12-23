import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import Notification from "@/models/Notification";

export const dynamic = "force-dynamic";

interface AdminSession {
  user?: {
    name?: string | null;
    email?: string | null;
    roles?: string[];
  };
}

function isAdminSession(session: AdminSession | null): boolean {
  const roles = session?.user?.roles;
  if (!Array.isArray(roles)) return false;
  return roles.some((r) => ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"].includes(r));
}

export async function PATCH(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const session = (await getServerSession(authOptions)) as AdminSession | null;
    if (!session || !isAdminSession(session)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await props.params;
    const body = await req.json();
    const action = body?.action;
    const adminNote =
      typeof body?.adminNote === "string" ? body.adminNote.trim().slice(0, 300) : "";

    if (action !== "approve" && action !== "reject") {
      return NextResponse.json(
        { error: "Invalid action. Expected 'approve' or 'reject'." },
        { status: 400 },
      );
    }

    await dbConnect();

    const paymentReq = await PaymentRequest.findById(id);
    if (!paymentReq) {
      return NextResponse.json(
        { error: "Payment request not found" },
        { status: 404 },
      );
    }

    if (paymentReq.status === "approved" && action === "approve") {
      return NextResponse.json(
        { error: "This payment request is already approved." },
        { status: 400 },
      );
    }

    const reviewer = session.user?.name || session.user?.email || "Admin";
    paymentReq.status = action === "approve" ? "approved" : "rejected";
    paymentReq.adminNote = adminNote;
    paymentReq.reviewedBy = reviewer;
    paymentReq.reviewedAt = new Date();
    await paymentReq.save();

    if (action === "approve") {
      await User.findByIdAndUpdate(paymentReq.user, {
        $set: { isPremium: true, premiumExpiryDate: null },
        $addToSet: { roles: "PREMIUM" },
      });

      await Notification.create({
        type: "PERSONAL",
        recipient: paymentReq.user,
        title: "Welcome to CSwithBS Lifetime PRO!",
        message: `Your payment (UTR: ${paymentReq.utrNumber}) has been verified. Your permanent PRO access is now active across all premium resources.`,
        link: "/courses",
      });
    } else {
      await Notification.create({
        type: "PERSONAL",
        recipient: paymentReq.user,
        title: "Payment Verification Update",
        message: adminNote
          ? `We could not verify your payment (UTR: ${paymentReq.utrNumber}): ${adminNote}. Please resubmit from the pricing page.`
          : `We could not verify your payment (UTR: ${paymentReq.utrNumber}). Please double-check the UTR and resubmit from the pricing page.`,
        link: "/pricing",
      });
    }

    return NextResponse.json({
      success: true,
      status: paymentReq.status,
      reviewedBy: paymentReq.reviewedBy,
      reviewedAt: paymentReq.reviewedAt.toISOString(),
    });
  } catch (error) {
    console.error("Failed to review payment request:", error);
    return NextResponse.json(
      { error: "Failed to update payment request" },
      { status: 500 },
    );
  }
}
