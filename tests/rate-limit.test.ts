import assert from "node:assert/strict";
import { getClientIp } from "../lib/security";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  // Stub DB env before importing lib/rate-limit.ts (which imports lib/db.ts)
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/unit_test_unused";
  const { runSharedRateLimit } = await import("../lib/rate-limit");

  await test("shared store enforces global limit across multiple separate serverless instances", async () => {
    const sharedCounts = new Map<string, number>();
    let dbCalls = 0;
    const sharedStore = {
      async incrementBucket(bucketKey: string) {
        dbCalls += 1;
        const next = (sharedCounts.get(bucketKey) || 0) + 1;
        sharedCounts.set(bucketKey, next);
        return next;
      },
    };

    const instanceABlocked = new Map<string, number>();
    const instanceBBlocked = new Map<string, number>();
    const now = 1_700_000_000_000;

    // 3 requests split across 2 cold instances with limit=2 -> only 2 allowed globally
    const r1 = await runSharedRateLimit({
      store: sharedStore,
      localBlocked: instanceABlocked,
      key: "login-ip:203.0.113.10",
      maxRequests: 2,
      windowMs: 60_000,
      now,
    });
    const r2 = await runSharedRateLimit({
      store: sharedStore,
      localBlocked: instanceBBlocked,
      key: "login-ip:203.0.113.10",
      maxRequests: 2,
      windowMs: 60_000,
      now,
    });
    const r3 = await runSharedRateLimit({
      store: sharedStore,
      localBlocked: instanceABlocked,
      key: "login-ip:203.0.113.10",
      maxRequests: 2,
      windowMs: 60_000,
      now,
    });
    const callsBeforeCachedBlock = dbCalls;
    const r4 = await runSharedRateLimit({
      store: sharedStore,
      localBlocked: instanceABlocked,
      key: "login-ip:203.0.113.10",
      maxRequests: 2,
      windowMs: 60_000,
      now,
    });

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 1);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 0);
    assert.equal(r3.allowed, false);
    assert.equal(r4.allowed, false);
    // Warm instance A short-circuits without hitting the shared DB again
    assert.equal(dbCalls, callsBeforeCachedBlock);

    // Next fixed window resets cleanly
    const rNextWindow = await runSharedRateLimit({
      store: sharedStore,
      localBlocked: instanceABlocked,
      key: "login-ip:203.0.113.10",
      maxRequests: 2,
      windowMs: 60_000,
      now: now + 60_000,
    });
    assert.equal(rNextWindow.allowed, true);
    assert.equal(rNextWindow.remaining, 1);
  });

  await test("getClientIp enforces header trust rules and rejects spoofed or malformed values", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevTrustProxy = process.env.TRUST_PROXY_HEADERS;
    const prevTrustCf = process.env.TRUST_CF_HEADERS;
    const env = process.env as Record<string, string | undefined>;

    try {
      // Untrusted production host ignores forwarding headers completely
      env.NODE_ENV = "production";
      delete env.VERCEL;
      delete env.TRUST_PROXY_HEADERS;
      delete env.TRUST_CF_HEADERS;

      const spoofReq = new Request("https://www.cswithbs.com/api/register", {
        headers: {
          "cf-connecting-ip": "198.51.100.1",
          "x-real-ip": "198.51.100.2",
          "x-forwarded-for": "198.51.100.3, 198.51.100.4",
        },
      });
      assert.equal(getClientIp(spoofReq), "127.0.0.1");

      // Vercel trusts x-vercel-forwarded-for over spoofed x-forwarded-for
      env.VERCEL = "1";
      const vercelReq = new Request("https://www.cswithbs.com/api/register", {
        headers: {
          "cf-connecting-ip": "1.1.1.1",
          "x-vercel-forwarded-for": "203.0.113.55",
          "x-forwarded-for": "9.9.9.9, 203.0.113.55",
        },
      });
      assert.equal(getClientIp(vercelReq), "203.0.113.55");

      // Vercel falls back to right-most valid IP in x-forwarded-for, ignoring spoofed left-most entry
      const xffReq = new Request("https://www.cswithbs.com/api/register", {
        headers: {
          "x-forwarded-for": "9.9.9.9, 203.0.113.77",
        },
      });
      assert.equal(getClientIp(xffReq), "203.0.113.77");

      // Malformed / injected header values are rejected
      const badReq = new Request("https://www.cswithbs.com/api/register", {
        headers: {
          "x-real-ip": "999.999.1.1",
          "x-forwarded-for": "not-an-ip, 2001:db8::1",
        },
      });
      assert.equal(getClientIp(badReq), "2001:db8::1");
    } finally {
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete env.VERCEL;
      else env.VERCEL = prevVercel;
      if (prevTrustProxy === undefined) delete env.TRUST_PROXY_HEADERS;
      else env.TRUST_PROXY_HEADERS = prevTrustProxy;
      if (prevTrustCf === undefined) delete env.TRUST_CF_HEADERS;
      else env.TRUST_CF_HEADERS = prevTrustCf;
    }
  });

  console.log(`\nALL ${passed} RATE LIMIT TESTS PASSED`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
