import mongoose from "mongoose";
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
    id?: string | null;
    name?: string | null;
    email?: string | null;
    roles?: string[];
  };
}

function isSuperAdminSession(session: AdminSession | null): boolean {
  const roles = session?.user?.roles;
  if (!Array.isArray(roles)) return false;
  return roles.some((r) => String(r).toUpperCase() === "SUPER_ADMIN");
}

function isAdminSession(session: AdminSession | null): boolean {
  const roles = session?.user?.roles;
  if (!Array.isArray(roles)) return false;
  return roles.some((r) =>
    ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"].includes(r),
  );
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
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json(
        { error: "Invalid payment request ID." },
        { status: 400 },
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const action = body?.action;
    const adminNote =
      typeof body?.adminNote === "string"
        ? body.adminNote.trim().slice(0, 300)
        : "";

    if (action !== "approve" && action !== "reject") {
      return NextResponse.json(
        { error: "Invalid action. Expected 'approve' or 'reject'." },
        { status: 400 },
      );
    }

    await dbConnect();

    const preCheck = await PaymentRequest.findById(id)
      .select("user status method")
      .lean();
    if (!preCheck) {
      return NextResponse.json(
        { error: "Payment request not found" },
        { status: 404 },
      );
    }

    if (
      !isSuperAdminSession(session) &&
      session.user?.id &&
      String(preCheck.user) === String(session.user.id)
    ) {
      return NextResponse.json(
        { error: "Admins cannot approve or reject their own payment request." },
        { status: 403 },
      );
    }

    const reviewer = session.user?.email || session.user?.name || "Admin";
    const nextStatus = action === "approve" ? "approved" : "rejected";

    // Atomic state transition: only pending manual requests can be approved/rejected
    const paymentReq = await PaymentRequest.findOneAndUpdate(
      { _id: id, status: "pending" },
      {
        $set: {
          status: nextStatus,
          adminNote,
          reviewedBy: reviewer,
          reviewedAt: new Date(),
        },
      },
      { new: true },
    );

    if (!paymentReq) {
      const existing = await PaymentRequest.findById(id)
        .select("status method")
        .lean();
      if (!existing) {
        return NextResponse.json(
          { error: "Payment request not found" },
          { status: 404 },
        );
      }
      if (existing.method === "razorpay_checkout") {
        return NextResponse.json(
          {
            error:
              "Auto-verified Razorpay payments cannot be manually modified here. Manage refunds in your Razorpay dashboard.",
          },
          { status: 409 },
        );
      }
      return NextResponse.json(
        {
          error: `This payment request was already ${existing.status} and cannot be changed.`,
        },
        { status: 409 },
      );
    }

    const targetUser = await User.findById(paymentReq.user).select("_id").lean();

    if (targetUser) {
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
    }

    return NextResponse.json({
      success: true,
      status: paymentReq.status,
      reviewedBy: paymentReq.reviewedBy,
      reviewedAt: paymentReq.reviewedAt?.toISOString() || null,
    });
  } catch (error) {
    console.error("Failed to review payment request:", error);
    return NextResponse.json(
      { error: "Failed to update payment request" },
      { status: 500 },
    );
  }
}
