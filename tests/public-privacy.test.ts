import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test("public collaboration gallery never populates or serializes student email", () => {
  const filePath = path.join(
    process.cwd(),
    "app",
    "(main)",
    "research",
    "collaborations",
    "page.tsx",
  );
  const source = fs.readFileSync(filePath, "utf8");
  assert.match(source, /export\s+const\s+revalidate\s*=\s*3600/);
  assert.doesNotMatch(source, /\.populate\([^)]*email/);
  assert.doesNotMatch(source, /\bemail\s*:/);
  assert.doesNotMatch(source, /\.student\.email\b/);
});

test("public collaboration detail page never populates student email", () => {
  const filePath = path.join(
    process.cwd(),
    "app",
    "(main)",
    "research",
    "collaborations",
    "[slug]",
    "page.tsx",
  );
  const source = fs.readFileSync(filePath, "utf8");
  assert.match(source, /export\s+const\s+revalidate\s*=\s*3600/);
  assert.doesNotMatch(source, /\.populate\([^)]*email/);
  assert.doesNotMatch(source, /\bemail\s*:/);
});

test("no public (non-admin, non-writers-hub) route populates user email", () => {
  const appDir = path.join(process.cwd(), "app");
  const offenders: string[] = [];

  for (const filePath of walkTsFiles(appDir)) {
    const rel = path.relative(process.cwd(), filePath).replace(/\\/g, "/");
    if (
      rel.startsWith("app/admin/") ||
      rel.startsWith("app/api/admin/") ||
      rel.startsWith("app/writers-hub/") ||
      rel.startsWith("app/api/writers-hub/")
    ) {
      continue;
    }
    const source = fs.readFileSync(filePath, "utf8");
    if (/\.populate\([^)]*\bemail\b/.test(source)) {
      offenders.push(rel);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Public files must not populate email: ${offenders.join(", ")}`,
  );
});

console.log(`\nALL ${passed} PUBLIC PRIVACY TESTS PASSED`);
