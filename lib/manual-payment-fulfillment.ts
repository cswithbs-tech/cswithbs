import crypto from "node:crypto";

export const PROCESSING_LEASE_MS = 2 * 60 * 1000;

export type ManualFulfillmentStatus =
  | "pending"
  | "processing"
  | "fulfilled"
  | "failed"
  | "not_required";

export interface ManualPaymentRecord {
  _id: string;
  user: string;
  method: string;
  status: "pending" | "approved" | "rejected";
  utrNumber: string;
  fulfillmentStatus?: ManualFulfillmentStatus | null;
  fulfillmentAttempts?: number;
  fulfillmentLastError?: string;
  fulfillmentLockedAt?: Date | string | null;
  fulfillmentLockToken?: string;
  fulfilledAt?: Date | string | null;
  notificationSentAt?: Date | string | null;
  notificationLockedAt?: Date | string | null;
  notificationLockToken?: string;
  adminNote?: string;
  reviewedBy?: string;
  reviewedAt?: Date | null;
}

export interface ManualPaymentUserRecord {
  _id: string;
  isPremium?: boolean;
  roles?: string[];
}

export interface ManualPaymentStore {
  findPaymentById(id: string): Promise<ManualPaymentRecord | null>;
  findUserById(userId: string): Promise<ManualPaymentUserRecord | null>;
  claimForApproval(params: {
    id: string;
    allowRetryApproved: boolean;
    staleBefore: Date;
    now: Date;
    lockToken: string;
    reviewer: string;
    adminNote: string;
  }): Promise<ManualPaymentRecord | null>;
  markFulfilled(params: {
    id: string;
    lockToken: string;
    now: Date;
  }): Promise<boolean>;
  markFulfillmentFailed(params: {
    id: string;
    lockToken: string;
    errorCode: string;
  }): Promise<boolean>;
  claimForRejection(params: {
    id: string;
    now: Date;
    reviewer: string;
    adminNote: string;
  }): Promise<ManualPaymentRecord | null>;
  grantUserPro(userId: string): Promise<ManualPaymentUserRecord | null>;
  claimNotificationSend(params: {
    id: string;
    now: Date;
    staleBefore: Date;
    lockToken: string;
  }): Promise<boolean>;
  markNotificationSent(params: {
    id: string;
    lockToken: string;
    now: Date;
  }): Promise<void>;
  releaseNotificationClaim(params: {
    id: string;
    lockToken: string;
  }): Promise<void>;
  createNotification(params: {
    recipient: string;
    title: string;
    message: string;
    link: string;
  }): Promise<void>;
}

export type ManualPaymentOutcome =
  | {
      ok: true;
      status: "approved" | "rejected";
      fulfillmentStatus: ManualFulfillmentStatus;
      notificationSent: boolean;
      reviewedBy: string;
      reviewedAt: string | null;
      fulfilledAt: string | null;
    }
  | {
      ok: false;
      httpStatus: number;
      code:
        | "not_found"
        | "user_not_found"
        | "forbidden"
        | "non_manual_method"
        | "already_processed"
        | "already_fulfilled"
        | "processing_in_progress"
        | "user_update_failed"
        | "entitlement_not_persisted"
        | "notification_failed";
      error: string;
    };

export function isStaleProcessingLock(
  lockedAt: Date | string | null | undefined,
  now: Date = new Date(),
  leaseMs: number = PROCESSING_LEASE_MS,
): boolean {
  if (!lockedAt) return true;
  const dt = new Date(lockedAt);
  if (Number.isNaN(dt.getTime())) return true;
  return now.getTime() - dt.getTime() >= leaseMs;
}

export function doesPaymentNeedReconciliation(params: {
  status?: string | null;
  fulfillmentStatus?: string | null;
  fulfillmentLockedAt?: Date | string | null;
  userHasPro: boolean;
  userExists: boolean;
  now?: Date;
}): boolean {
  if (params.status !== "approved") return false;
  if (!params.userExists || !params.userHasPro) return true;
  if (params.fulfillmentStatus === "failed") return true;
  if (
    params.fulfillmentStatus === "processing" &&
    isStaleProcessingLock(params.fulfillmentLockedAt, params.now)
  ) {
    return true;
  }
  return false;
}

function isUserEntitled(user: ManualPaymentUserRecord | null): boolean {
  if (!user) return false;
  const roles = Array.isArray(user.roles)
    ? user.roles.map((r) => String(r).toUpperCase())
    : [];
  return Boolean(user.isPremium) && roles.includes("PREMIUM");
}

async function deliverNotificationOnce(
  store: ManualPaymentStore,
  paymentId: string,
  payload: { recipient: string; title: string; message: string; link: string },
  now: Date,
): Promise<boolean> {
  const lockToken = crypto.randomUUID();
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const claimed = await store.claimNotificationSend({
    id: paymentId,
    now,
    staleBefore,
    lockToken,
  });
  if (!claimed) return false;

  try {
    await store.createNotification(payload);
    await store.markNotificationSent({ id: paymentId, lockToken, now });
    return true;
  } catch (notifError) {
    console.error("Failed to create payment notification:", paymentId, notifError);
    await store.releaseNotificationClaim({ id: paymentId, lockToken });
    return false;
  }
}

export async function approveOrRetryManualUpiPayment(params: {
  store: ManualPaymentStore;
  id: string;
  actorId?: string | null;
  actorIsSuperAdmin: boolean;
  reviewer: string;
  adminNote: string;
  isRetry: boolean;
  now?: Date;
}): Promise<ManualPaymentOutcome> {
  const now = params.now ?? new Date();
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS);

  const existing = await params.store.findPaymentById(params.id);
  if (!existing) {
    return {
      ok: false,
      httpStatus: 404,
      code: "not_found",
      error: "Payment request not found",
    };
  }

  if (
    !params.actorIsSuperAdmin &&
    params.actorId &&
    String(existing.user) === String(params.actorId)
  ) {
    return {
      ok: false,
      httpStatus: 403,
      code: "forbidden",
      error: "Admins cannot approve or reject their own payment request.",
    };
  }

  if (existing.method === "razorpay_checkout") {
    return {
      ok: false,
      httpStatus: 409,
      code: "non_manual_method",
      error:
        "Auto-verified Razorpay payments cannot be manually modified here. Manage refunds in your Razorpay dashboard.",
    };
  }

  if (existing.method !== "upi_request") {
    return {
      ok: false,
      httpStatus: 409,
      code: "non_manual_method",
      error: "Only manual UPI payment requests can be modified via this endpoint.",
    };
  }

  if (!params.isRetry && existing.status !== "pending") {
    return {
      ok: false,
      httpStatus: 409,
      code: "already_processed",
      error: `This payment request was already ${existing.status} and cannot be changed.`,
    };
  }

  if (params.isRetry) {
    if (existing.status !== "approved") {
      return {
        ok: false,
        httpStatus: 409,
        code: "already_processed",
        error: "Only approved manual UPI requests can retry fulfillment.",
      };
    }
    if (
      existing.fulfillmentStatus === "processing" &&
      !isStaleProcessingLock(existing.fulfillmentLockedAt, now)
    ) {
      return {
        ok: false,
        httpStatus: 409,
        code: "processing_in_progress",
        error: "Fulfillment is currently in progress. Please retry in a moment.",
      };
    }
  }

  // Verify the target user exists BEFORE transitioning the payment out of pending
  const preUser = await params.store.findUserById(existing.user);
  if (!preUser) {
    if (existing.status === "approved") {
      await params.store.markFulfillmentFailed({
        id: existing._id,
        lockToken: existing.fulfillmentLockToken || "",
        errorCode: "user_not_found",
      });
    }
    return {
      ok: false,
      httpStatus: 404,
      code: "user_not_found",
      error: "Target user account not found. Payment was not finalized.",
    };
  }

  // Atomic state transition into approved + processing with a unique fencing lock token
  const lockToken = crypto.randomUUID();
  const claimed = await params.store.claimForApproval({
    id: params.id,
    allowRetryApproved: params.isRetry,
    staleBefore,
    now,
    lockToken,
    reviewer: params.reviewer,
    adminNote: params.adminNote || existing.adminNote || "",
  });

  if (!claimed) {
    const latest = await params.store.findPaymentById(params.id);
    if (!latest) {
      return {
        ok: false,
        httpStatus: 404,
        code: "not_found",
        error: "Payment request not found",
      };
    }
    if (
      latest.fulfillmentStatus === "processing" &&
      !isStaleProcessingLock(latest.fulfillmentLockedAt, now)
    ) {
      return {
        ok: false,
        httpStatus: 409,
        code: "processing_in_progress",
        error: "Another administrator is currently processing this payment.",
      };
    }
    if (latest.status === "approved" && latest.fulfillmentStatus === "fulfilled") {
      return {
        ok: false,
        httpStatus: 409,
        code: "already_fulfilled",
        error: "This payment request is already approved and fulfilled.",
      };
    }
    return {
      ok: false,
      httpStatus: 409,
      code: "already_processed",
      error: `This payment request was already ${latest.status} and cannot be changed.`,
    };
  }

  let updatedUser: ManualPaymentUserRecord | null;
  try {
    updatedUser = await params.store.grantUserPro(claimed.user);
  } catch (userError) {
    console.error("Failed to grant PRO to user:", claimed.user, userError);
    await params.store.markFulfillmentFailed({
      id: claimed._id,
      lockToken,
      errorCode: "user_update_failed",
    });
    return {
      ok: false,
      httpStatus: 500,
      code: "user_update_failed",
      error:
        "Payment is marked approved with failed fulfillment. Use Retry Fulfillment to activate PRO safely.",
    };
  }

  if (!updatedUser) {
    await params.store.markFulfillmentFailed({
      id: claimed._id,
      lockToken,
      errorCode: "user_not_found",
    });
    return {
      ok: false,
      httpStatus: 404,
      code: "user_not_found",
      error:
        "Target user account no longer exists. Payment is marked with failed fulfillment for reconciliation.",
    };
  }

  if (!isUserEntitled(updatedUser)) {
    await params.store.markFulfillmentFailed({
      id: claimed._id,
      lockToken,
      errorCode: "entitlement_not_persisted",
    });
    return {
      ok: false,
      httpStatus: 500,
      code: "entitlement_not_persisted",
      error:
        "Could not confirm PRO entitlement persistence. Use Retry Fulfillment to complete activation.",
    };
  }

  const finalized = await params.store.markFulfilled({
    id: claimed._id,
    lockToken,
    now,
  });
  if (!finalized) {
    return {
      ok: false,
      httpStatus: 409,
      code: "processing_in_progress",
      error: "Fulfillment lock was superseded by a newer retry. Refresh to check latest status.",
    };
  }

  const notificationSent = await deliverNotificationOnce(
    params.store,
    claimed._id,
    {
      recipient: claimed.user,
      title: "Welcome to CSwithBS Lifetime PRO!",
      message: `Your payment (UTR: ${claimed.utrNumber}) has been verified. Your permanent PRO access is now active across all premium resources.`,
      link: "/courses",
    },
    now,
  );

  return {
    ok: true,
    status: "approved",
    fulfillmentStatus: "fulfilled",
    notificationSent,
    reviewedBy: claimed.reviewedBy || params.reviewer,
    reviewedAt: claimed.reviewedAt ? new Date(claimed.reviewedAt).toISOString() : now.toISOString(),
    fulfilledAt: now.toISOString(),
  };
}

export async function rejectManualUpiPayment(params: {
  store: ManualPaymentStore;
  id: string;
  actorId?: string | null;
  actorIsSuperAdmin: boolean;
  reviewer: string;
  adminNote: string;
  now?: Date;
}): Promise<ManualPaymentOutcome> {
  const now = params.now ?? new Date();
  const existing = await params.store.findPaymentById(params.id);
  if (!existing) {
    return {
      ok: false,
      httpStatus: 404,
      code: "not_found",
      error: "Payment request not found",
    };
  }

  if (
    !params.actorIsSuperAdmin &&
    params.actorId &&
    String(existing.user) === String(params.actorId)
  ) {
    return {
      ok: false,
      httpStatus: 403,
      code: "forbidden",
      error: "Admins cannot approve or reject their own payment request.",
    };
  }

  if (existing.method === "razorpay_checkout") {
    return {
      ok: false,
      httpStatus: 409,
      code: "non_manual_method",
      error:
        "Auto-verified Razorpay payments cannot be manually modified here. Manage refunds in your Razorpay dashboard.",
    };
  }

  if (existing.method !== "upi_request") {
    return {
      ok: false,
      httpStatus: 409,
      code: "non_manual_method",
      error: "Only manual UPI payment requests can be modified via this endpoint.",
    };
  }

  const claimed = await params.store.claimForRejection({
    id: params.id,
    now,
    reviewer: params.reviewer,
    adminNote: params.adminNote,
  });

  if (!claimed) {
    return {
      ok: false,
      httpStatus: 409,
      code: "already_processed",
      error: `This payment request was already ${existing.status} and cannot be changed.`,
    };
  }

  const targetUser = await params.store.findUserById(claimed.user);
  const notificationSent = targetUser
    ? await deliverNotificationOnce(
        params.store,
        claimed._id,
        {
          recipient: claimed.user,
          title: "Payment Verification Update",
          message: params.adminNote
            ? `We could not verify your payment (UTR: ${claimed.utrNumber}): ${params.adminNote}. Please resubmit from the pricing page.`
            : `We could not verify your payment (UTR: ${claimed.utrNumber}). Please double-check the UTR and resubmit from the pricing page.`,
          link: "/pricing",
        },
        now,
      )
    : false;

  return {
    ok: true,
    status: "rejected",
    fulfillmentStatus: "not_required",
    notificationSent,
    reviewedBy: claimed.reviewedBy || params.reviewer,
    reviewedAt: claimed.reviewedAt ? new Date(claimed.reviewedAt).toISOString() : now.toISOString(),
    fulfilledAt: null,
  };
}

export async function retryManualUpiNotification(params: {
  store: ManualPaymentStore;
  id: string;
  now?: Date;
}): Promise<ManualPaymentOutcome> {
  const now = params.now ?? new Date();
  const existing = await params.store.findPaymentById(params.id);
  if (!existing) {
    return {
      ok: false,
      httpStatus: 404,
      code: "not_found",
      error: "Payment request not found",
    };
  }

  if (existing.method !== "upi_request") {
    return {
      ok: false,
      httpStatus: 409,
      code: "non_manual_method",
      error: "Only manual UPI payment requests support notification retry here.",
    };
  }

  if (existing.status === "pending") {
    return {
      ok: false,
      httpStatus: 409,
      code: "already_processed",
      error: "Pending requests do not have a review notification yet.",
    };
  }

  if (existing.status === "approved" && existing.fulfillmentStatus !== "fulfilled") {
    return {
      ok: false,
      httpStatus: 409,
      code: "already_processed",
      error: "Complete PRO fulfillment before sending the approval notification.",
    };
  }

  if (existing.notificationSentAt) {
    return {
      ok: true,
      status: existing.status,
      fulfillmentStatus: existing.fulfillmentStatus || (existing.status === "approved" ? "fulfilled" : "not_required"),
      notificationSent: true,
      reviewedBy: existing.reviewedBy || "",
      reviewedAt: existing.reviewedAt ? new Date(existing.reviewedAt).toISOString() : null,
      fulfilledAt: existing.fulfilledAt ? new Date(existing.fulfilledAt).toISOString() : null,
    };
  }

  const targetUser = await params.store.findUserById(existing.user);
  if (!targetUser) {
    return {
      ok: false,
      httpStatus: 404,
      code: "user_not_found",
      error: "Target user account no longer exists.",
    };
  }

  const payload =
    existing.status === "approved"
      ? {
          recipient: existing.user,
          title: "Welcome to CSwithBS Lifetime PRO!",
          message: `Your payment (UTR: ${existing.utrNumber}) has been verified. Your permanent PRO access is now active across all premium resources.`,
          link: "/courses",
        }
      : {
          recipient: existing.user,
          title: "Payment Verification Update",
          message: existing.adminNote
            ? `We could not verify your payment (UTR: ${existing.utrNumber}): ${existing.adminNote}. Please resubmit from the pricing page.`
            : `We could not verify your payment (UTR: ${existing.utrNumber}). Please double-check the UTR and resubmit from the pricing page.`,
          link: "/pricing",
        };

  const sent = await deliverNotificationOnce(params.store, existing._id, payload, now);
  if (!sent) {
    return {
      ok: false,
      httpStatus: 500,
      code: "notification_failed",
      error: "Failed to deliver notification. Please retry.",
    };
  }

  return {
    ok: true,
    status: existing.status,
    fulfillmentStatus: existing.fulfillmentStatus || (existing.status === "approved" ? "fulfilled" : "not_required"),
    notificationSent: true,
    reviewedBy: existing.reviewedBy || "",
    reviewedAt: existing.reviewedAt ? new Date(existing.reviewedAt).toISOString() : null,
    fulfilledAt: existing.fulfilledAt ? new Date(existing.fulfilledAt).toISOString() : null,
  };
}
