import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import Notification from "@/models/Notification";
import { isAdmin, isSuperAdmin } from "@/lib/authz";
import {
  approveOrRetryManualUpiPayment,
  rejectManualUpiPayment,
  retryManualUpiNotification,
  type ManualPaymentRecord,
  type ManualPaymentStore,
  type ManualPaymentUserRecord,
} from "@/lib/manual-payment-fulfillment";

export const dynamic = "force-dynamic";

interface AdminSession {
  user?: {
    id?: string | null;
    name?: string | null;
    email?: string | null;
    roles?: string[];
  };
}

function toPaymentRecord(doc: Record<string, unknown> | null): ManualPaymentRecord | null {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    user: String(doc.user),
    method: String(doc.method || ""),
    status: doc.status as ManualPaymentRecord["status"],
    utrNumber: String(doc.utrNumber || ""),
    fulfillmentStatus: (doc.fulfillmentStatus as ManualPaymentRecord["fulfillmentStatus"]) ?? null,
    fulfillmentAttempts: typeof doc.fulfillmentAttempts === "number" ? doc.fulfillmentAttempts : 0,
    fulfillmentLastError: typeof doc.fulfillmentLastError === "string" ? doc.fulfillmentLastError : "",
    fulfillmentLockedAt: (doc.fulfillmentLockedAt as Date | string | null | undefined) ?? null,
    fulfillmentLockToken: typeof doc.fulfillmentLockToken === "string" ? doc.fulfillmentLockToken : "",
    fulfilledAt: (doc.fulfilledAt as Date | string | null | undefined) ?? null,
    notificationSentAt: (doc.notificationSentAt as Date | string | null | undefined) ?? null,
    notificationLockedAt: (doc.notificationLockedAt as Date | string | null | undefined) ?? null,
    notificationLockToken: typeof doc.notificationLockToken === "string" ? doc.notificationLockToken : "",
    adminNote: typeof doc.adminNote === "string" ? doc.adminNote : "",
    reviewedBy: typeof doc.reviewedBy === "string" ? doc.reviewedBy : "",
    reviewedAt: doc.reviewedAt ? new Date(doc.reviewedAt as Date | string) : null,
  };
}

function toUserRecord(doc: Record<string, unknown> | null): ManualPaymentUserRecord | null {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    isPremium: Boolean(doc.isPremium),
    roles: Array.isArray(doc.roles) ? doc.roles.map((r) => String(r)) : [],
  };
}

function createMongooseStore(): ManualPaymentStore {
  return {
    async findPaymentById(id) {
      const doc = await PaymentRequest.findById(id)
        .select(
          "user method status utrNumber fulfillmentStatus fulfillmentAttempts fulfillmentLastError fulfillmentLockedAt fulfillmentLockToken fulfilledAt notificationSentAt notificationLockedAt notificationLockToken adminNote reviewedBy reviewedAt",
        )
        .lean();
      return toPaymentRecord(doc as Record<string, unknown> | null);
    },
    async findUserById(userId) {
      if (!mongoose.Types.ObjectId.isValid(userId)) return null;
      const doc = await User.findById(userId)
        .select("_id isPremium roles")
        .lean();
      return toUserRecord(doc as Record<string, unknown> | null);
    },
    async claimForApproval({
      id,
      allowRetryApproved,
      staleBefore,
      now,
      lockToken,
      reviewer,
      adminNote,
    }) {
      const filter = allowRetryApproved
        ? {
            _id: id,
            method: "upi_request",
            status: "approved",
            $or: [
              { fulfillmentStatus: { $in: ["failed", "pending", null] } },
              { fulfillmentStatus: { $exists: false } },
              {
                fulfillmentStatus: "processing",
                fulfillmentLockedAt: { $lt: staleBefore },
              },
              {
                fulfillmentStatus: "processing",
                fulfillmentLockedAt: null,
              },
              { fulfillmentStatus: "fulfilled" },
            ],
          }
        : {
            _id: id,
            status: "pending",
            method: "upi_request",
          };

      const doc = await PaymentRequest.findOneAndUpdate(
        filter,
        {
          $set: {
            status: "approved",
            fulfillmentStatus: "processing",
            fulfillmentLockedAt: now,
            fulfillmentLockToken: lockToken,
            fulfillmentLastError: "",
            adminNote,
            reviewedBy: reviewer,
            reviewedAt: now,
          },
          $inc: { fulfillmentAttempts: 1 },
        },
        { new: true },
      ).lean();

      return toPaymentRecord(doc as Record<string, unknown> | null);
    },
    async markFulfilled({ id, lockToken, now }) {
      const doc = await PaymentRequest.findOneAndUpdate(
        {
          _id: id,
          status: "approved",
          method: "upi_request",
          fulfillmentLockToken: lockToken,
        },
        {
          $set: {
            fulfillmentStatus: "fulfilled",
            fulfillmentLockedAt: null,
            fulfillmentLockToken: "",
            fulfilledAt: now,
            fulfillmentLastError: "",
          },
        },
        { new: true },
      )
        .select("_id")
        .lean();
      return Boolean(doc);
    },
    async markFulfillmentFailed({ id, lockToken, errorCode }) {
      const doc = await PaymentRequest.findOneAndUpdate(
        {
          _id: id,
          status: "approved",
          method: "upi_request",
          fulfillmentLockToken: lockToken,
        },
        {
          $set: {
            fulfillmentStatus: "failed",
            fulfillmentLockedAt: null,
            fulfillmentLockToken: "",
            fulfillmentLastError: errorCode,
          },
        },
        { new: true },
      )
        .select("_id")
        .lean();
      return Boolean(doc);
    },
    async claimForRejection({ id, now, reviewer, adminNote }) {
      const doc = await PaymentRequest.findOneAndUpdate(
        { _id: id, status: "pending", method: "upi_request" },
        {
          $set: {
            status: "rejected",
            fulfillmentStatus: "not_required",
            fulfillmentLockedAt: null,
            fulfillmentLastError: "",
            adminNote,
            reviewedBy: reviewer,
            reviewedAt: now,
          },
        },
        { new: true },
      ).lean();
      return toPaymentRecord(doc as Record<string, unknown> | null);
    },
    async grantUserPro(userId) {
      if (!mongoose.Types.ObjectId.isValid(userId)) return null;
      const doc = await User.findByIdAndUpdate(
        userId,
        {
          $set: { isPremium: true, premiumExpiryDate: null },
          $addToSet: { roles: "PREMIUM" },
        },
        { new: true },
      )
        .select("_id isPremium roles")
        .lean();
      return toUserRecord(doc as Record<string, unknown> | null);
    },
    async claimNotificationSend({ id, now, staleBefore, lockToken }) {
      const doc = await PaymentRequest.findOneAndUpdate(
        {
          _id: id,
          notificationSentAt: null,
          $or: [
            { notificationLockedAt: null },
            { notificationLockedAt: { $exists: false } },
            { notificationLockedAt: { $lt: staleBefore } },
          ],
        },
        {
          $set: {
            notificationLockedAt: now,
            notificationLockToken: lockToken,
          },
        },
        { new: true },
      )
        .select("_id")
        .lean();
      return Boolean(doc);
    },
    async markNotificationSent({ id, lockToken, now }) {
      await PaymentRequest.findOneAndUpdate(
        { _id: id, notificationLockToken: lockToken },
        {
          $set: {
            notificationSentAt: now,
            notificationLockedAt: null,
            notificationLockToken: "",
          },
        },
      );
    },
    async releaseNotificationClaim({ id, lockToken }) {
      await PaymentRequest.findOneAndUpdate(
        { _id: id, notificationLockToken: lockToken },
        {
          $set: {
            notificationLockedAt: null,
            notificationLockToken: "",
          },
        },
      );
    },
    async createNotification({ recipient, title, message, link }) {
      await Notification.create({
        type: "PERSONAL",
        recipient,
        title,
        message,
        link,
      });
    },
  };
}

export async function PATCH(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const session = (await getServerSession(authOptions)) as AdminSession | null;
    if (!session || !isAdmin(session.user)) {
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

    if (
      action !== "approve" &&
      action !== "reject" &&
      action !== "retry_fulfillment" &&
      action !== "retry_notification"
    ) {
      return NextResponse.json(
        {
          error:
            "Invalid action. Expected 'approve', 'reject', 'retry_fulfillment', or 'retry_notification'.",
        },
        { status: 400 },
      );
    }

    await dbConnect();

    const store = createMongooseStore();
    const reviewer = session.user?.email || session.user?.name || "Admin";
    const actorId = session.user?.id ?? null;
    const actorIsSuperAdmin = isSuperAdmin(session.user);

    const outcome =
      action === "approve" || action === "retry_fulfillment"
        ? await approveOrRetryManualUpiPayment({
            store,
            id,
            actorId,
            actorIsSuperAdmin,
            reviewer,
            adminNote,
            isRetry: action === "retry_fulfillment",
          })
        : action === "reject"
          ? await rejectManualUpiPayment({
              store,
              id,
              actorId,
              actorIsSuperAdmin,
              reviewer,
              adminNote,
            })
          : await retryManualUpiNotification({ store, id });

    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.error, code: outcome.code },
        { status: outcome.httpStatus },
      );
    }

    return NextResponse.json({
      success: true,
      status: outcome.status,
      fulfillmentStatus: outcome.fulfillmentStatus,
      notificationSent: outcome.notificationSent,
      reviewedBy: outcome.reviewedBy,
      reviewedAt: outcome.reviewedAt,
      fulfilledAt: outcome.fulfilledAt,
    });
  } catch (error) {
    console.error("Failed to review payment request:", error);
    return NextResponse.json(
      { error: "Failed to update payment request" },
      { status: 500 },
    );
  }
}
