import crypto from "crypto";

export const RAZORPAY_ORDER_ID_REGEX = /^order_[A-Za-z0-9]{6,40}$/;
export const RAZORPAY_PAYMENT_ID_REGEX = /^pay_[A-Za-z0-9]{6,40}$/;

export interface RazorpayRemoteOrder {
  id: string;
  amount: number;
  currency: string;
  status?: string;
  notes?: Record<string, unknown>;
}

export interface RazorpayRemotePayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
}

export function verifyRazorpaySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expectedSignature = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const sigBuffer = Buffer.from(signature, "utf8");
  const expectedBuffer = Buffer.from(expectedSignature, "utf8");

  if (sigBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(sigBuffer, expectedBuffer);
}

export function validateRazorpayRemoteEntities(params: {
  order: RazorpayRemoteOrder;
  payment: RazorpayRemotePayment;
  expectedOrderId: string;
  expectedPaymentId: string;
  expectedUserId: string;
  expectedAmountPaise: number;
  expectedCurrency: string;
}): { ok: true } | { ok: false; status: number; error: string } {
  const {
    order,
    payment,
    expectedOrderId,
    expectedPaymentId,
    expectedUserId,
    expectedAmountPaise,
    expectedCurrency,
  } = params;

  if (order.id !== expectedOrderId || payment.id !== expectedPaymentId) {
    return { ok: false, status: 400, error: "Payment identifiers do not match." };
  }

  if (payment.order_id !== expectedOrderId) {
    return {
      ok: false,
      status: 400,
      error: "Payment does not belong to the specified order.",
    };
  }

  const orderUserId = String(order.notes?.userId || "");
  if (!orderUserId || orderUserId !== expectedUserId) {
    return {
      ok: false,
      status: 403,
      error: "This order does not belong to the current account.",
    };
  }

  if (String(payment.status || "").toLowerCase() !== "captured") {
    return {
      ok: false,
      status: 400,
      error: "Payment has not been captured yet.",
    };
  }

  if (Number(payment.amount) !== Number(expectedAmountPaise)) {
    return {
      ok: false,
      status: 400,
      error: "Payment amount does not match the expected order amount.",
    };
  }

  if (
    String(payment.currency || "").toUpperCase() !==
    expectedCurrency.toUpperCase()
  ) {
    return {
      ok: false,
      status: 400,
      error: "Payment currency mismatch.",
    };
  }

  return { ok: true };
}

export interface FulfillmentInput {
  orderId: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  paymentStatus: string;
  activeMode: "test" | "live";
  source: "verify" | "webhook";
  actorUserId?: string;
  remoteOrderUserId?: string;
}

export type FulfillmentErrorCode =
  | "invalid_identifiers"
  | "order_not_found"
  | "mode_mismatch"
  | "user_mismatch"
  | "payment_not_captured"
  | "amount_mismatch"
  | "currency_mismatch"
  | "duplicate_payment"
  | "order_conflict"
  | "user_not_found"
  | "entitlement_failed";

/**
 * Pure validation helper for Razorpay fulfillment inputs vs persisted order.
 * Kept DB-free so automated unit tests can run deterministically without MongoDB.
 */
export function validateFulfillmentAgainstOrder(params: {
  orderDoc: {
    orderId: string;
    user: string;
    expectedAmountPaise: number;
    currency: string;
    mode: "test" | "live";
    paymentId?: string;
  };
  input: FulfillmentInput;
}):
  | { ok: true }
  | { ok: false; status: number; code: FulfillmentErrorCode; error: string } {
  const { orderDoc, input } = params;

  if (
    !RAZORPAY_ORDER_ID_REGEX.test(input.orderId) ||
    !RAZORPAY_PAYMENT_ID_REGEX.test(input.paymentId)
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_identifiers",
      error: "Malformed Razorpay payment identifiers.",
    };
  }

  if (orderDoc.mode !== input.activeMode) {
    return {
      ok: false,
      status: 400,
      code: "mode_mismatch",
      error: "Payment mode mismatch between order and active Razorpay key.",
    };
  }

  if (input.actorUserId && String(orderDoc.user) !== String(input.actorUserId)) {
    return {
      ok: false,
      status: 403,
      code: "user_mismatch",
      error: "This order does not belong to your account.",
    };
  }

  if (
    input.remoteOrderUserId !== undefined &&
    (!input.remoteOrderUserId ||
      String(input.remoteOrderUserId) !== String(orderDoc.user))
  ) {
    return {
      ok: false,
      status: 403,
      code: "user_mismatch",
      error: "Order user metadata does not match the recorded owner.",
    };
  }

  if (String(input.paymentStatus || "").toLowerCase() !== "captured") {
    return {
      ok: false,
      status: 400,
      code: "payment_not_captured",
      error: "Payment has not been captured yet.",
    };
  }

  if (Number(input.amountPaise) !== Number(orderDoc.expectedAmountPaise)) {
    return {
      ok: false,
      status: 400,
      code: "amount_mismatch",
      error: "Payment amount does not match the expected order amount.",
    };
  }

  if (
    String(input.currency || "").toUpperCase() !==
    String(orderDoc.currency || "INR").toUpperCase()
  ) {
    return {
      ok: false,
      status: 400,
      code: "currency_mismatch",
      error: "Payment currency mismatch.",
    };
  }

  if (orderDoc.paymentId && orderDoc.paymentId !== input.paymentId) {
    return {
      ok: false,
      status: 409,
      code: "order_conflict",
      error: "This order has already been bound to a different payment.",
    };
  }

  return { ok: true };
}
