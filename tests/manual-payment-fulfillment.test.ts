import assert from "node:assert/strict";
import {
  approveOrRetryManualUpiPayment,
  doesPaymentNeedReconciliation,
  isStaleProcessingLock,
  PROCESSING_LEASE_MS,
  rejectManualUpiPayment,
  retryManualUpiNotification,
  type ManualPaymentRecord,
  type ManualPaymentStore,
  type ManualPaymentUserRecord,
} from "../lib/manual-payment-fulfillment";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function createFakeStore(options?: {
  payment?: Partial<ManualPaymentRecord> | null;
  user?: ManualPaymentUserRecord | null;
  failGrantOnce?: boolean;
  returnUnentitledUser?: boolean;
  deleteUserBeforeGrant?: boolean;
  failNotificationOnce?: boolean;
}) {
  const payment: ManualPaymentRecord | null =
    options?.payment === null
      ? null
      : {
          _id: "payreq_1",
          user: "user_1",
          method: "upi_request",
          status: "pending",
          utrNumber: "UTR123456789012",
          fulfillmentStatus: "pending",
          fulfillmentAttempts: 0,
          fulfillmentLastError: "",
          fulfillmentLockedAt: null,
          fulfilledAt: null,
          notificationSentAt: null,
          adminNote: "",
          reviewedBy: "",
          reviewedAt: null,
          ...options?.payment,
        };

  let user: ManualPaymentUserRecord | null =
    options?.user === undefined
      ? { _id: "user_1", isPremium: false, roles: ["USER"] }
      : options.user;

  let failGrantOnce = Boolean(options?.failGrantOnce);
  let failNotificationOnce = Boolean(options?.failNotificationOnce);
  let notificationsCreated = 0;
  let grantCalls = 0;

  const store: ManualPaymentStore = {
    async findPaymentById(id) {
      return payment && payment._id === id ? { ...payment } : null;
    },
    async findUserById(userId) {
      return user && user._id === userId ? { ...user, roles: [...(user.roles || [])] } : null;
    },
    async claimForApproval({ id, allowRetryApproved, staleBefore, now, lockToken, reviewer, adminNote }) {
      if (!payment || payment._id !== id || payment.method !== "upi_request") return null;
      if (!allowRetryApproved) {
        if (payment.status !== "pending") return null;
      } else {
        if (payment.status !== "approved") return null;
        if (
          payment.fulfillmentStatus === "processing" &&
          !isStaleProcessingLock(payment.fulfillmentLockedAt, now)
        ) {
          return null;
        }
        if (
          payment.fulfillmentStatus === "processing" &&
          payment.fulfillmentLockedAt &&
          new Date(payment.fulfillmentLockedAt) >= staleBefore
        ) {
          return null;
        }
      }
      payment.status = "approved";
      payment.fulfillmentStatus = "processing";
      payment.fulfillmentLockedAt = now;
      payment.fulfillmentLockToken = lockToken;
      payment.fulfillmentLastError = "";
      payment.fulfillmentAttempts = (payment.fulfillmentAttempts || 0) + 1;
      payment.adminNote = adminNote;
      payment.reviewedBy = reviewer;
      payment.reviewedAt = now;
      return { ...payment };
    },
    async markFulfilled({ id, lockToken, now }) {
      if (!payment || payment._id !== id || payment.fulfillmentLockToken !== lockToken) {
        return false;
      }
      payment.fulfillmentStatus = "fulfilled";
      payment.fulfillmentLockedAt = null;
      payment.fulfillmentLockToken = "";
      payment.fulfilledAt = now;
      payment.fulfillmentLastError = "";
      return true;
    },
    async markFulfillmentFailed({ id, lockToken, errorCode }) {
      if (!payment || payment._id !== id || payment.fulfillmentLockToken !== lockToken) {
        return false;
      }
      payment.fulfillmentStatus = "failed";
      payment.fulfillmentLockedAt = null;
      payment.fulfillmentLockToken = "";
      payment.fulfillmentLastError = errorCode;
      return true;
    },
    async claimForRejection({ id, now, reviewer, adminNote }) {
      if (!payment || payment._id !== id || payment.method !== "upi_request") return null;
      if (payment.status !== "pending") return null;
      payment.status = "rejected";
      payment.fulfillmentStatus = "not_required";
      payment.fulfillmentLockedAt = null;
      payment.adminNote = adminNote;
      payment.reviewedBy = reviewer;
      payment.reviewedAt = now;
      return { ...payment };
    },
    async grantUserPro(userId) {
      grantCalls += 1;
      if (options?.deleteUserBeforeGrant) {
        user = null;
        return null;
      }
      if (failGrantOnce) {
        failGrantOnce = false;
        throw new Error("Simulated MongoDB write failure");
      }
      if (!user || user._id !== userId) return null;
      if (options?.returnUnentitledUser) {
        return { _id: user._id, isPremium: false, roles: ["USER"] };
      }
      user.isPremium = true;
      user.roles = Array.from(new Set([...(user.roles || []), "PREMIUM"]));
      return { ...user, roles: [...user.roles] };
    },
    async claimNotificationSend({ id, now, staleBefore, lockToken }) {
      if (!payment || payment._id !== id || payment.notificationSentAt) return false;
      if (
        payment.notificationLockedAt &&
        new Date(payment.notificationLockedAt) >= staleBefore
      ) {
        return false;
      }
      payment.notificationLockedAt = now;
      payment.notificationLockToken = lockToken;
      return true;
    },
    async markNotificationSent({ id, lockToken, now }) {
      if (payment && payment._id === id && payment.notificationLockToken === lockToken) {
        payment.notificationSentAt = now;
        payment.notificationLockedAt = null;
        payment.notificationLockToken = "";
      }
    },
    async releaseNotificationClaim({ id, lockToken }) {
      if (payment && payment._id === id && payment.notificationLockToken === lockToken) {
        payment.notificationLockedAt = null;
        payment.notificationLockToken = "";
      }
    },
    async createNotification() {
      if (failNotificationOnce) {
        failNotificationOnce = false;
        throw new Error("Simulated notification outage");
      }
      notificationsCreated += 1;
    },
  };

  return {
    store,
    getPayment: () => payment,
    getUser: () => user,
    getNotificationsCreated: () => notificationsCreated,
    getGrantCalls: () => grantCalls,
  };
}

async function main() {
  await test("valid UPI approval activates PRO, marks fulfilled, and sends welcome notification once", async () => {
    const ctx = createFakeStore();
    const res = await approveOrRetryManualUpiPayment({
      store: ctx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "Verified",
      isRetry: false,
    });
    assert.equal(res.ok, true);
    assert.equal(ctx.getPayment()?.status, "approved");
    assert.equal(ctx.getPayment()?.fulfillmentStatus, "fulfilled");
    assert.equal(ctx.getPayment()?.fulfillmentAttempts, 1);
    assert.equal(ctx.getUser()?.isPremium, true);
    assert.equal(ctx.getUser()?.roles?.includes("PREMIUM"), true);
    assert.equal(ctx.getNotificationsCreated(), 1);
  });

  await test("concurrent approvals allow only one claim and reject duplicate with 409", async () => {
    const ctx = createFakeStore();
    const [a, b] = await Promise.all([
      approveOrRetryManualUpiPayment({
        store: ctx.store,
        id: "payreq_1",
        actorId: "admin_1",
        actorIsSuperAdmin: false,
        reviewer: "a@cswithbs.com",
        adminNote: "",
        isRetry: false,
      }),
      approveOrRetryManualUpiPayment({
        store: ctx.store,
        id: "payreq_1",
        actorId: "admin_2",
        actorIsSuperAdmin: false,
        reviewer: "b@cswithbs.com",
        adminNote: "",
        isRetry: false,
      }),
    ]);
    const okCount = [a, b].filter((r) => r.ok).length;
    const conflict = [a, b].find((r) => !r.ok);
    assert.equal(okCount, 1);
    assert.equal(conflict && !conflict.ok ? conflict.httpStatus : 0, 409);
    assert.equal(ctx.getGrantCalls(), 1);
    assert.equal(ctx.getNotificationsCreated(), 1);
  });

  await test("deleted user before approval returns 404 without flipping payment to approved", async () => {
    const ctx = createFakeStore({ user: null });
    const res = await approveOrRetryManualUpiPayment({
      store: ctx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: false,
    });
    assert.equal(res.ok, false);
    assert.equal(!res.ok && res.httpStatus, 404);
    assert.equal(ctx.getPayment()?.status, "pending");
  });

  await test("DB failure during user update marks failed (no pending revert trap) and retry_fulfillment succeeds", async () => {
    const ctx = createFakeStore({ failGrantOnce: true });
    const first = await approveOrRetryManualUpiPayment({
      store: ctx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: false,
    });
    assert.equal(first.ok, false);
    assert.equal(!first.ok && first.httpStatus, 500);
    assert.equal(ctx.getPayment()?.status, "approved");
    assert.equal(ctx.getPayment()?.fulfillmentStatus, "failed");
    assert.equal(ctx.getPayment()?.fulfillmentLastError, "user_update_failed");
    assert.equal(ctx.getUser()?.isPremium, false);

    const retry = await approveOrRetryManualUpiPayment({
      store: ctx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: true,
    });
    assert.equal(retry.ok, true);
    assert.equal(ctx.getPayment()?.fulfillmentStatus, "fulfilled");
    assert.equal(ctx.getPayment()?.fulfillmentAttempts, 2);
    assert.equal(ctx.getUser()?.isPremium, true);
    assert.equal(ctx.getNotificationsCreated(), 1);
  });

  await test("unpersisted entitlement and mid-flight user deletion both mark fulfillment failed", async () => {
    const ctxUnentitled = createFakeStore({ returnUnentitledUser: true });
    const r1 = await approveOrRetryManualUpiPayment({
      store: ctxUnentitled.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: false,
    });
    assert.equal(r1.ok, false);
    assert.equal(!r1.ok && r1.code, "entitlement_not_persisted");
    assert.equal(ctxUnentitled.getPayment()?.fulfillmentStatus, "failed");

    const ctxDeleted = createFakeStore({ deleteUserBeforeGrant: true });
    const r2 = await approveOrRetryManualUpiPayment({
      store: ctxDeleted.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: false,
    });
    assert.equal(r2.ok, false);
    assert.equal(!r2.ok && r2.httpStatus, 404);
    assert.equal(ctxDeleted.getPayment()?.fulfillmentStatus, "failed");
  });

  await test("stale processing lock is retryable while active lock returns 409", async () => {
    const now = new Date("2026-12-27T10:00:00.000Z");
    const activeCtx = createFakeStore({
      payment: {
        status: "approved",
        fulfillmentStatus: "processing",
        fulfillmentLockedAt: new Date(now.getTime() - 10_000),
      },
    });
    const activeRes = await approveOrRetryManualUpiPayment({
      store: activeCtx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: true,
      now,
    });
    assert.equal(activeRes.ok, false);
    assert.equal(!activeRes.ok && activeRes.httpStatus, 409);

    const staleCtx = createFakeStore({
      payment: {
        status: "approved",
        fulfillmentStatus: "processing",
        fulfillmentLockedAt: new Date(now.getTime() - PROCESSING_LEASE_MS - 1000),
      },
    });
    const staleRes = await approveOrRetryManualUpiPayment({
      store: staleCtx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: true,
      now,
    });
    assert.equal(staleRes.ok, true);
    assert.equal(staleCtx.getPayment()?.fulfillmentStatus, "fulfilled");
  });

  await test("notification failure leaves fulfillment fulfilled and retry_notification recovers cleanly", async () => {
    const ctx = createFakeStore({ failNotificationOnce: true });
    const res = await approveOrRetryManualUpiPayment({
      store: ctx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.ok && res.notificationSent, false);
    assert.equal(ctx.getPayment()?.fulfillmentStatus, "fulfilled");
    assert.equal(ctx.getPayment()?.notificationSentAt, null);

    const retry = await retryManualUpiNotification({
      store: ctx.store,
      id: "payreq_1",
    });
    assert.equal(retry.ok, true);
    assert.equal(retry.ok && retry.notificationSent, true);
    assert.equal(ctx.getNotificationsCreated(), 1);
    assert.equal(ctx.getGrantCalls(), 1);
  });

  await test("stale lockToken cannot overwrite newer retry and stale notification lease recovers after crash", async () => {
    const now = new Date("2026-12-27T12:00:00.000Z");
    const ctx = createFakeStore({
      payment: {
        status: "approved",
        fulfillmentStatus: "processing",
        fulfillmentLockedAt: now,
        fulfillmentLockToken: "newer-token",
        notificationSentAt: null,
        notificationLockedAt: new Date(now.getTime() - PROCESSING_LEASE_MS - 1000),
        notificationLockToken: "crashed-notif-token",
      },
    });
    const staleWrite = await ctx.store.markFulfilled({
      id: "payreq_1",
      lockToken: "old-delayed-token",
      now,
    });
    assert.equal(staleWrite, false);
    assert.equal(ctx.getPayment()?.fulfillmentStatus, "processing");

    // Simulate crashed notification lease recovery (notificationSentAt was never set)
    await ctx.store.markFulfilled({
      id: "payreq_1",
      lockToken: "newer-token",
      now,
    });
    const notifRetry = await retryManualUpiNotification({
      store: ctx.store,
      id: "payreq_1",
      now,
    });
    assert.equal(notifRetry.ok, true);
    assert.equal(ctx.getNotificationsCreated(), 1);
    assert.ok(ctx.getPayment()?.notificationSentAt);
  });

  await test("rejects Razorpay rows and self-approval by non-SUPER_ADMIN, and reconciliation flags gaps", async () => {
    const rzpCtx = createFakeStore({ payment: { method: "razorpay_checkout" } });
    const rzpRes = await rejectManualUpiPayment({
      store: rzpCtx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
    });
    assert.equal(rzpRes.ok, false);
    assert.equal(!rzpRes.ok && rzpRes.httpStatus, 409);

    const selfCtx = createFakeStore({ payment: { user: "admin_1" }, user: { _id: "admin_1", isPremium: false, roles: ["ADMIN"] } });
    const selfRes = await approveOrRetryManualUpiPayment({
      store: selfCtx.store,
      id: "payreq_1",
      actorId: "admin_1",
      actorIsSuperAdmin: false,
      reviewer: "admin@cswithbs.com",
      adminNote: "",
      isRetry: false,
    });
    assert.equal(selfRes.ok, false);
    assert.equal(!selfRes.ok && selfRes.httpStatus, 403);

    assert.equal(
      doesPaymentNeedReconciliation({ status: "approved", fulfillmentStatus: "fulfilled", userExists: true, userHasPro: true }),
      false,
    );
    assert.equal(
      doesPaymentNeedReconciliation({ status: "approved", fulfillmentStatus: "failed", userExists: true, userHasPro: false }),
      true,
    );
    assert.equal(
      doesPaymentNeedReconciliation({ status: "approved", fulfillmentStatus: "fulfilled", userExists: false, userHasPro: false }),
      true,
    );
    assert.equal(
      doesPaymentNeedReconciliation({ status: "approved", fulfillmentStatus: "fulfilled", userExists: true, userHasPro: false }),
      true,
    );
    assert.equal(
      doesPaymentNeedReconciliation({ status: "pending", fulfillmentStatus: "pending", userExists: true, userHasPro: false }),
      false,
    );
  });

  console.log(`\nALL ${passed} MANUAL PAYMENT FULFILLMENT TESTS PASSED`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
