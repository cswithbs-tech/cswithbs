import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  verifyRazorpaySignature,
  validateRazorpayRemoteEntities,
  RAZORPAY_ORDER_ID_REGEX,
  RAZORPAY_PAYMENT_ID_REGEX,
} from "../lib/razorpay-verify";
import {
  parseProPriceToPaise,
  parseProAmountForUpi,
  hasActiveProAccess,
  sanitizeResourcesForViewer,
  sanitizePublicProConfig,
  DEFAULT_PRO_CONFIG,
} from "../lib/pro-settings";
import {
  ALL_ROLES,
  normalizeRoles,
  isValidAppRole,
  isSuperAdmin,
  isAdmin,
  isStaff,
  canModifyUserAccess,
} from "../lib/authz";
import {
  sanitizeHtmlContent,
  escapeHtml,
  isSafeUrl,
  isValidUploadMagicBytes,
} from "../lib/security";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// --- Razorpay Signatures & Remote Validation ---
const SECRET = "test_secret_key_for_unit_tests_only";
const ORDER_ID = "order_ABC123456789";
const PAYMENT_ID = "pay_XYZ123456789";
const USER_ID = "664c1234567890abcdef1234";

function sign(orderId: string, paymentId: string, secret = SECRET): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

test("valid HMAC signature passes and invalid fails", () => {
  assert.equal(verifyRazorpaySignature(ORDER_ID, PAYMENT_ID, sign(ORDER_ID, PAYMENT_ID), SECRET), true);
  assert.equal(verifyRazorpaySignature(ORDER_ID, PAYMENT_ID, sign(ORDER_ID, PAYMENT_ID, "wrong"), SECRET), false);
  assert.equal(RAZORPAY_ORDER_ID_REGEX.test("bad_id"), false);
  assert.equal(RAZORPAY_PAYMENT_ID_REGEX.test("bad_pay"), false);
});

test("remote Razorpay entity validation rejects uncaptured, wrong amount/currency/user", () => {
  const baseOrder = { id: ORDER_ID, amount: 19900, currency: "INR", notes: { userId: USER_ID } };
  const basePayment = { id: PAYMENT_ID, order_id: ORDER_ID, amount: 19900, currency: "INR", status: "captured" };
  assert.equal(validateRazorpayRemoteEntities({ order: baseOrder, payment: basePayment, expectedOrderId: ORDER_ID, expectedPaymentId: PAYMENT_ID, expectedUserId: USER_ID, expectedAmountPaise: 19900, expectedCurrency: "INR" }).ok, true);
  assert.equal(validateRazorpayRemoteEntities({ order: baseOrder, payment: { ...basePayment, status: "authorized" }, expectedOrderId: ORDER_ID, expectedPaymentId: PAYMENT_ID, expectedUserId: USER_ID, expectedAmountPaise: 19900, expectedCurrency: "INR" }).ok, false);
  assert.equal(validateRazorpayRemoteEntities({ order: baseOrder, payment: { ...basePayment, amount: 100 }, expectedOrderId: ORDER_ID, expectedPaymentId: PAYMENT_ID, expectedUserId: USER_ID, expectedAmountPaise: 19900, expectedCurrency: "INR" }).ok, false);
  assert.equal(validateRazorpayRemoteEntities({ order: baseOrder, payment: { ...basePayment, currency: "USD" }, expectedOrderId: ORDER_ID, expectedPaymentId: PAYMENT_ID, expectedUserId: USER_ID, expectedAmountPaise: 19900, expectedCurrency: "INR" }).ok, false);
  assert.equal(validateRazorpayRemoteEntities({ order: { ...baseOrder, notes: { userId: "other" } }, payment: basePayment, expectedOrderId: ORDER_ID, expectedPaymentId: PAYMENT_ID, expectedUserId: USER_ID, expectedAmountPaise: 19900, expectedCurrency: "INR" }).ok, false);
});

// --- Pricing & Entitlements ---
test("strict INR price parser handles decimals and rejects ambiguous strings", () => {
  assert.equal(parseProPriceToPaise("₹199"), 19900);
  assert.equal(parseProPriceToPaise("INR 199.50"), 19950);
  assert.equal(parseProPriceToPaise("₹1,499"), 149900);
  assert.equal(parseProPriceToPaise("₹199 (was ₹499)"), null);
  assert.equal(parseProPriceToPaise("₹0"), null);
  assert.equal(parseProAmountForUpi("₹199.50"), "199.50");
  assert.equal(parseProAmountForUpi("₹199 (was ₹499)"), null);
});

test("hasActiveProAccess & sanitizeResourcesForViewer enforce paywall rules", () => {
  assert.equal(hasActiveProAccess({ isPremium: false, roles: ["USER"] }), false);
  assert.equal(hasActiveProAccess({ isPremium: false, roles: ["PREMIUM"] }), true);
  assert.equal(hasActiveProAccess({ isPremium: true, roles: ["PREMIUM"], premiumExpiryDate: "2020-01-01T00:00:00Z" }), false);
  assert.equal(hasActiveProAccess({ isPremium: true, roles: ["PREMIUM"], premiumExpiryDate: null }), true);
  assert.equal(hasActiveProAccess({ isPremium: false, roles: ["ADMIN"] }), true);

  const items = [
    { title: "Free", url: "https://res.cloudinary.com/demo/free.pdf", isPremium: false },
    { title: "Pro", url: "https://res.cloudinary.com/demo/pro.pdf", isPremium: true },
  ];
  assert.equal(sanitizeResourcesForViewer(items, false)[1].url, "");
  assert.equal(sanitizeResourcesForViewer(items, true)[1].url, "https://res.cloudinary.com/demo/pro.pdf");
});

test("sanitizePublicProConfig hides payment destinations when payments or methods are disabled", () => {
  const full = {
    ...DEFAULT_PRO_CONFIG,
    paymentsEnabled: false,
    upiEnabled: true,
    upiId: "demo@upi",
    upiQrUrl: "https://res.cloudinary.com/demo/qr.jpg",
    whatsappEnabled: true,
    whatsappNumber: "9876543210",
    razorpayEnabled: true,
    razorpayUrl: "https://rzp.io/l/test",
  };
  const off = sanitizePublicProConfig(full, true);
  assert.equal(off.upiEnabled, false);
  assert.equal(off.upiId, "");
  assert.equal(off.upiQrUrl, "");
  assert.equal(off.whatsappEnabled, false);
  assert.equal(off.whatsappNumber, "");
  assert.equal(off.razorpayEnabled, false);
  assert.equal(off.razorpayUrl, "");

  const onNoRazorpay = sanitizePublicProConfig({ ...full, paymentsEnabled: true }, false);
  assert.equal(onNoRazorpay.upiEnabled, true);
  assert.equal(onNoRazorpay.upiId, "demo@upi");
  assert.equal(onNoRazorpay.whatsappEnabled, true);
  assert.equal(onNoRazorpay.whatsappNumber, "9876543210");
  assert.equal(onNoRazorpay.razorpayEnabled, false);
  assert.equal(onNoRazorpay.razorpayUrl, "");
});

// --- RBAC Matrix ---
test("RBAC excludes legacy EDITOR and enforces admin hierarchy & self-escalation ban", () => {
  assert.equal(isValidAppRole("EDITOR"), false);
  assert.deepEqual([...ALL_ROLES], ["USER", "PREMIUM", "WRITER", "ADMIN", "SUPER_ADMIN"]);
  assert.deepEqual(normalizeRoles({ roles: ["writer", "USER"], role: "WRITER" }), ["WRITER", "USER"]);
  assert.equal(isStaff({ roles: ["WRITER"] }), true);
  assert.equal(isAdmin({ roles: ["WRITER"] }), false);
  assert.equal(isSuperAdmin({ roles: ["ADMIN"] }), false);
  assert.equal(canModifyUserAccess({ actor: { id: "a1", roles: ["ADMIN"] }, target: { id: "a1", roles: ["ADMIN"] }, changingAccessFlags: true }).ok, false);
  assert.equal(canModifyUserAccess({ actor: { id: "a1", roles: ["ADMIN"] }, target: { id: "s1", roles: ["SUPER_ADMIN"] }, changingAccessFlags: true }).ok, false);
  assert.equal(canModifyUserAccess({ actor: { id: "a1", roles: ["ADMIN"] }, target: { id: "u1", roles: ["USER"] }, requestedRoles: ["WRITER"] }).ok, true);
  assert.equal(canModifyUserAccess({ actor: { id: "s1", roles: ["SUPER_ADMIN"] }, target: { id: "a1", roles: ["ADMIN"] }, requestedRoles: ["SUPER_ADMIN"] }).ok, true);
});

// --- XSS, URL & Upload Validation ---
test("sanitizeHtmlContent blocks XSS while preserving TipTap content and YouTube embeds", () => {
  assert.equal(sanitizeHtmlContent("<p>Ok</p><script>alert(1)</script>").includes("<script"), false);
  assert.equal(sanitizeHtmlContent('<svg onload="alert(1)"><img src="x" onerror="alert(2)">').includes("onerror"), false);
  assert.equal(sanitizeHtmlContent('<a href="javascript:alert(1)">Click</a>').includes("javascript:"), false);
  assert.equal(sanitizeHtmlContent('<iframe src="https://evil.test" srcdoc="<script>1</script>"></iframe>').includes("evil.test"), false);
  assert.equal(sanitizeHtmlContent('<iframe src="https://www.youtube.com/embed/abc"></iframe>').includes("youtube.com/embed/abc"), true);
  assert.equal(sanitizeHtmlContent('<table><tr><td>1</td></tr></table>').includes("<table>"), true);
});

test("escapeHtml, isSafeUrl, and magic bytes validation work strictly", () => {
  assert.equal(escapeHtml('<a href="x">y</a>').includes("<a"), false);
  assert.equal(isSafeUrl("https://cswithbs.com"), true);
  assert.equal(isSafeUrl("/courses"), true);
  assert.equal(isSafeUrl("//evil.com"), false);
  assert.equal(isSafeUrl("javascript:alert(1)"), false);

  const pdf = Buffer.from("%PDF-1.7 sample header bytes");
  const mp4AsAvif = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const realAvif = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
  assert.equal(isValidUploadMagicBytes(pdf, "application/pdf"), true);
  assert.equal(isValidUploadMagicBytes(realAvif, "image/avif"), true);
  assert.equal(isValidUploadMagicBytes(mp4AsAvif, "image/avif"), false);
});

console.log(`\nALL ${passed} SECURITY & RBAC TESTS PASSED`);
