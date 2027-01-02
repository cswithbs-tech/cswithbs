import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  isSensitiveAnalyticsPath,
  sanitizeAnalyticsPath,
  sanitizeAnalyticsReferrer,
  sanitizeVercelAnalyticsUrl,
} from "../lib/analytics-sanitize";
import {
  normalizeBlogSearchParams,
  resolveBlogCategoryFilterIds,
  resolveBlogSortSpec,
  type CategorySummary,
} from "../lib/blog-query";

let passed = 0;

function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function main() {
  // 1. Analytics URL & referrer sanitization
  test("isSensitiveAnalyticsPath blocks token-bearing, auth, profile, and staff routes", () => {
    for (const p of [
      "/newsletter/confirm?token=secret123",
      "/newsletter/preferences?token=abc",
      "/unsubscribe?token=xyz",
      "/login",
      "/signup?ref=email",
      "/profile/507f1f77bcf86cd799439011",
      "/admin/newsletter",
      "/writers-hub/posts",
      "/api/subscribe",
    ]) {
      assert.equal(isSensitiveAnalyticsPath(p), true, `expected sensitive: ${p}`);
    }
    assert.equal(isSensitiveAnalyticsPath("/blog/my-post?utm_source=x"), false);
    assert.equal(isSensitiveAnalyticsPath("/courses/dbms"), false);
  });

  test("sanitizeAnalyticsPath strips query/fragment and bounds UTM params", () => {
    const res = sanitizeAnalyticsPath(
      "/blog/hello?token=SECRET_MARKER&email=a@b.com&utm_source=news!letter&utm_campaign=ny2027#section",
    );
    assert.equal(res.isSensitive, false);
    assert.equal(res.pathname, "/blog/hello");
    assert.equal(res.utmSource, "newsletter");
    assert.equal(res.utmCampaign, "ny2027");
    assert.doesNotMatch(JSON.stringify(res), /SECRET_MARKER|a@b\.com|section/);

    const sens = sanitizeAnalyticsPath("/newsletter/confirm?token=DO_NOT_LEAK&utm_source=mail");
    assert.equal(sens.isSensitive, true);
    assert.equal(sens.utmSource, "");
  });

  test("sanitizeAnalyticsReferrer keeps origin only and drops malformed/non-http URLs", () => {
    assert.equal(
      sanitizeAnalyticsReferrer("https://mail.google.com/mail/u/0/?token=SECRET#inbox/123"),
      "https://mail.google.com",
    );
    assert.equal(sanitizeAnalyticsReferrer("javascript:alert(1)"), "");
    assert.equal(sanitizeAnalyticsReferrer("not a url"), "");
    assert.equal(sanitizeAnalyticsReferrer(""), "");
  });

  test("sanitizeVercelAnalyticsUrl drops sensitive routes and strips queries", () => {
    assert.equal(
      sanitizeVercelAnalyticsUrl("https://www.cswithbs.com/newsletter/confirm?token=abc"),
      null,
    );
    assert.equal(
      sanitizeVercelAnalyticsUrl("https://www.cswithbs.com/blog/test?ref=SECRET#top"),
      "https://www.cswithbs.com/blog/test",
    );
  });

  // 2. Blog searchParams normalization, intersection & tie-breaker sort
  test("normalizeBlogSearchParams handles arrays, blanks, Unicode, bad page & sort", () => {
    const n = normalizeBlogSearchParams({
      q: ["  বাংলা আর্টিকেল  ", "second"],
      lang: ["", "Bengali"],
      genre: "  ",
      category: ["Tech", "Other"],
      sort: "hacked",
      page: "-5",
    });
    assert.equal(n.q, "বাংলা আর্টিকেল");
    assert.equal(n.lang, "Bengali");
    assert.equal(n.genre, "All");
    assert.equal(n.category, "Tech");
    assert.equal(n.sort, "newest");
    assert.equal(n.page, 1);
  });

  test("resolveBlogCategoryFilterIds strictly intersects category, lang & genre", () => {
    const cats: CategorySummary[] = [
      { _id: "c1", name: "Systems", language: "English", genre: "CS", isActive: true },
      { _id: "c2", name: "Literature", language: "Bengali", genre: "Essay", isActive: true },
    ];
    assert.equal(
      resolveBlogCategoryFilterIds(cats, { category: "All", lang: "All", genre: "All" }),
      null,
    );
    assert.deepEqual(
      resolveBlogCategoryFilterIds(cats, { category: "Systems", lang: "English", genre: "CS" }),
      ["c1"],
    );
    // Conflicting filter: category is English, lang is Bengali -> empty intersection (never overrides lang!)
    assert.deepEqual(
      resolveBlogCategoryFilterIds(cats, { category: "Systems", lang: "Bengali", genre: "All" }),
      [],
    );
  });

  test("resolveBlogSortSpec provides deterministic secondary _id tie-breaker", () => {
    assert.deepEqual(resolveBlogSortSpec("newest"), { createdAt: -1, _id: -1 });
    assert.deepEqual(resolveBlogSortSpec("oldest"), { createdAt: 1, _id: 1 });
    assert.deepEqual(resolveBlogSortSpec("popular"), { views: -1, createdAt: -1, _id: -1 });
  });

  // 3. CI lint regression gate fixture test
  test("check-lint-regression.mjs passes unchanged baseline and fails on deliberate new violation", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cswithbs-lint-test-"));
    try {
      const baseFile = path.join(tmpDir, "base.json");
      const sameFile = path.join(tmpDir, "same.json");
      const badFile = path.join(tmpDir, "bad.json");
      const script = path.resolve(process.cwd(), ".github/scripts/check-lint-regression.mjs");

      const basePayload = [
        {
          filePath: path.resolve(process.cwd(), "app/example.ts"),
          errorCount: 1,
          warningCount: 0,
          messages: [{ ruleId: "@typescript-eslint/no-explicit-any", severity: 2 }],
        },
      ];
      const badPayload = [
        {
          filePath: path.resolve(process.cwd(), "app/example.ts"),
          errorCount: 2,
          warningCount: 0,
          messages: [
            { ruleId: "@typescript-eslint/no-explicit-any", severity: 2 },
            { ruleId: "react-hooks/purity", severity: 2 },
          ],
        },
      ];

      fs.writeFileSync(baseFile, JSON.stringify(basePayload));
      fs.writeFileSync(sameFile, JSON.stringify(basePayload));
      fs.writeFileSync(badFile, JSON.stringify(badPayload));

      // Same count passes
      execFileSync(process.execPath, [script, baseFile, sameFile], { stdio: "pipe" });

      // New violation fails with exit code 1
      let failed = false;
      try {
        execFileSync(process.execPath, [script, baseFile, badFile], { stdio: "pipe" });
      } catch {
        failed = true;
      }
      assert.equal(failed, true, "lint regression script must fail on new violation");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nALL ${passed} SITE FIXES TESTS PASSED`);
}

main();
