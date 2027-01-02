#!/usr/bin/env node
/**
 * Compares two ESLint JSON reports by (repoRelativeFilePath, ruleId, severity).
 * Works across different absolute checkout roots (e.g. GitHub Actions worktrees).
 *
 * Flags:
 *   --base-root <dir>  Optional root directory used to normalize baseline filePath entries
 *   --head-root <dir>  Optional root directory used to normalize head filePath entries
 *
 * Exit codes:
 *   0 = no new violations (or baseline explicitly absent)
 *   1 = one or more new violations introduced
 *   2 = invalid usage, missing/malformed head report, or malformed baseline report
 */
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  let baseRoot = process.cwd();
  let headRoot = process.cwd();
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base-root" && i + 1 < argv.length) {
      baseRoot = argv[++i];
    } else if (arg === "--head-root" && i + 1 < argv.length) {
      headRoot = argv[++i];
    } else {
      positional.push(arg);
    }
  }
  return { baselinePath: positional[0], headPath: positional[1], baseRoot, headRoot };
}

function summarize(filePath, rootDir) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    console.error(`Failed to read or parse ESLint report at ${filePath}:`, err?.message || err);
    process.exit(2);
  }
  if (!Array.isArray(raw)) {
    console.error(`Malformed ESLint JSON report at ${filePath}: expected an array.`);
    process.exit(2);
  }

  const normalizedRoot = path.resolve(rootDir);
  const counts = new Map();
  let errors = 0;
  let warnings = 0;

  for (const entry of raw) {
    if (!entry || typeof entry.filePath !== "string") {
      console.error(`Malformed ESLint entry in ${filePath}: missing string filePath.`);
      process.exit(2);
    }
    const rel = path.isAbsolute(entry.filePath)
      ? path.relative(normalizedRoot, path.resolve(entry.filePath)).replace(/\\/g, "/")
      : entry.filePath.replace(/\\/g, "/");
    errors += Number(entry.errorCount || 0);
    warnings += Number(entry.warningCount || 0);
    for (const msg of Array.isArray(entry.messages) ? entry.messages : []) {
      const rule = msg.ruleId || "parse";
      const sev = msg.severity === 2 ? "error" : "warn";
      const key = `${rel}::${rule}::${sev}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return { counts, errors, warnings };
}

const { baselinePath, headPath, baseRoot, headRoot } = parseArgs(process.argv.slice(2));
if (!baselinePath || !headPath) {
  console.error(
    "Usage: node .github/scripts/check-lint-regression.mjs [--base-root <dir>] [--head-root <dir>] <baseline.json> <head.json>",
  );
  process.exit(2);
}

if (!fs.existsSync(headPath)) {
  console.error(`Head ESLint report is missing at ${headPath}.`);
  process.exit(2);
}

const head = summarize(headPath, headRoot);

if (!fs.existsSync(baselinePath)) {
  console.log(`No baseline report at ${baselinePath}; head has ${head.errors} errors, ${head.warnings} warnings.`);
  console.log("Skipping diff gate explicitly due to missing base history.");
  process.exit(0);
}

const base = summarize(baselinePath, baseRoot);
const regressions = [];

for (const [key, headCount] of head.counts.entries()) {
  const baseCount = base.counts.get(key) || 0;
  if (headCount > baseCount) {
    const [file, rule, sev] = key.split("::");
    regressions.push({ file, rule, sev, baseCount, headCount, delta: headCount - baseCount });
  }
}

console.log(`ESLint baseline: ${base.errors} errors, ${base.warnings} warnings`);
console.log(`ESLint head:     ${head.errors} errors, ${head.warnings} warnings`);

if (regressions.length > 0) {
  console.error(`\nFOUND ${regressions.length} NEW ESLint REGRESSION(S):`);
  for (const r of regressions) {
    console.error(`  [${r.sev}] ${r.file} (${r.rule}): ${r.baseCount} -> ${r.headCount} (+${r.delta})`);
  }
  process.exit(1);
}

console.log("No new ESLint violations introduced.");
