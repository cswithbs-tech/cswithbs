import assert from "node:assert/strict";
import {
  canViewPaymentScreenshot,
  getPaymentScreenshotApiUrl,
  isSafeLegacyCloudinaryUrl,
} from "../lib/payment-screenshot";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("canViewPaymentScreenshot allows owner and admins only", () => {
  assert.equal(canViewPaymentScreenshot(null, "u1"), false);
  assert.equal(canViewPaymentScreenshot({ id: "u2", roles: ["USER"] }, "u1"), false);
  assert.equal(canViewPaymentScreenshot({ id: "u2", roles: ["PREMIUM"] }, "u1"), false);
  assert.equal(canViewPaymentScreenshot({ id: "u2", roles: ["WRITER"] }, "u1"), false);
  assert.equal(canViewPaymentScreenshot({ id: "u1", roles: ["USER"] }, "u1"), true);
  assert.equal(canViewPaymentScreenshot({ id: "a1", roles: ["ADMIN"] }, "u1"), true);
  assert.equal(canViewPaymentScreenshot({ id: "s1", roles: ["SUPER_ADMIN"] }, "u1"), true);
});

test("getPaymentScreenshotApiUrl hides raw Cloudinary URLs behind protected route", () => {
  assert.equal(
    getPaymentScreenshotApiUrl({ _id: "abc123", screenshotPublicId: "cswithbs/payment_proofs/x" }),
    "/api/payments/abc123/screenshot",
  );
  assert.equal(
    getPaymentScreenshotApiUrl({ _id: "abc123", screenshotUrl: "https://res.cloudinary.com/demo/image/upload/x.png" }),
    "/api/payments/abc123/screenshot",
  );
  assert.equal(getPaymentScreenshotApiUrl({ _id: "abc123" }), "");
});

test("isSafeLegacyCloudinaryUrl allows only HTTPS res.cloudinary.com", () => {
  assert.equal(
    isSafeLegacyCloudinaryUrl("https://res.cloudinary.com/demo/image/upload/v1/a.png"),
    true,
  );
  assert.equal(isSafeLegacyCloudinaryUrl("http://res.cloudinary.com/demo/a.png"), false);
  assert.equal(isSafeLegacyCloudinaryUrl("https://evil.example/a.png"), false);
  assert.equal(isSafeLegacyCloudinaryUrl("javascript:alert(1)"), false);
});

console.log(`\nALL ${passed} PAYMENT SCREENSHOT TESTS PASSED`);
