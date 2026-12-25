import assert from "node:assert/strict";
import { validateFulfillmentAgainstOrder } from "../lib/razorpay-verify";

const BASE_ORDER = {
  orderId: "order_TEST12345678",
  user: "664c1234567890abcdef1234",
  expectedAmountPaise: 19900,
  currency: "INR",
  mode: "test" as const,
};

const BASE_INPUT = {
  orderId: "order_TEST12345678",
  paymentId: "pay_TEST98765432",
  amountPaise: 19900,
  currency: "INR",
  paymentStatus: "captured",
  activeMode: "test" as const,
  source: "verify" as const,
  actorUserId: "664c1234567890abcdef1234",
  remoteOrderUserId: "664c1234567890abcdef1234",
};

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("valid payment matches order completely", () => {
  const res = validateFulfillmentAgainstOrder({ orderDoc: BASE_ORDER, input: BASE_INPUT });
  assert.equal(res.ok, true);
});

test("rejects mode mismatch (test order vs live key)", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, activeMode: "live" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "mode_mismatch");
});

test("rejects malformed identifiers", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, paymentId: "not_a_razorpay_id" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "invalid_identifiers");
});

test("rejects wrong authenticated actor user with 403", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, actorUserId: "664c00000000000000000001" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 403);
    assert.equal(res.code, "user_mismatch");
  }
});

test("rejects mismatched remote order.notes.userId", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, remoteOrderUserId: "other_user" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "user_mismatch");
});

test("rejects uncaptured payment", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, paymentStatus: "authorized" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "payment_not_captured");
});

test("rejects wrong amount", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, amountPaise: 100 },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "amount_mismatch");
});

test("rejects wrong currency", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: BASE_ORDER,
    input: { ...BASE_INPUT, currency: "USD" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "currency_mismatch");
});

test("rejects different paymentId on already-bound order", () => {
  const res = validateFulfillmentAgainstOrder({
    orderDoc: { ...BASE_ORDER, paymentId: "pay_FIRST1111111" },
    input: { ...BASE_INPUT, paymentId: "pay_SECOND222222" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 409);
    assert.equal(res.code, "order_conflict");
  }
});

console.log(`\nALL ${passed} P0 PAYMENT FULFILLMENT TESTS PASSED`);
