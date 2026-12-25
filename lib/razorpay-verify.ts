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
