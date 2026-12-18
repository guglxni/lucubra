/**
 * Rung 1: diff policy (docs/math/06-verification-ladder.md). Parses `git diff -U0`
 * style unified diffs and rejects the cheap cheats before anything runs.
 */
import type { RungResult } from "../contracts.ts";
import { sha256Hex } from "./artifact.ts";

export interface FileDiff {
  oldPath: string | null;
  newPath: string | null;
  added: { line: number; text: string }[];
  removed: { line: number; text: string }[];
}

const stripPrefix = (p: string): string | null => (p === "/dev/null" ? null : p.replace(/^[ab]\//, ""));

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      cur = { oldPath: null, newPath: null, added: [], removed: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith("--- ")) { cur.oldPath = stripPrefix(raw.slice(4).trim()); continue; }
    if (raw.startsWith("+++ ")) { cur.newPath = stripPrefix(raw.slice(4).trim()); continue; }
    if (raw.startsWith("rename from ")) { cur.oldPath = raw.slice(12); continue; }
    if (raw.startsWith("rename to ")) { cur.newPath = raw.slice(10); continue; }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); continue; }
    if (raw.startsWith("+")) cur.added.push({ line: newLine++, text: raw.slice(1) });
    else if (raw.startsWith("-")) cur.removed.push({ line: oldLine++, text: raw.slice(1) });
    else if (raw.startsWith(" ")) { oldLine++; newLine++; }
  }
  return files;
}

export interface DiffPolicy {
  maxChangedLines: number;
  failClosedPaths: string[];
  isTestFile: (path: string) => boolean;
}

export const DEFAULT_POLICY: DiffPolicy = {
  maxChangedLines: 200,
  failClosedPaths: ["auth/", "payments/", "migrations/", ".github/workflows/"],
  isTestFile: (p) => /(^|\/)(test|tests|__tests__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p),
};

const SKIP_RE = /\b(?:it|test|describe)\.(?:skip|only|todo)\b|\b(?:xit|xdescribe|fit|fdescribe)\s*\(/;
const DANGER_RE = /\beval\s*\(|\bnew\s+Function\s*\(|(?<![\w.])Function\s*\(|\bReflect\.|__proto__/;
const TEST_DECL_RE = /\b(?:it|test)\s*\(/;

export function checkDiffPolicy(files: FileDiff[], policy: DiffPolicy = DEFAULT_POLICY): string[] {
  const problems: string[] = [];
  let changed = 0;
  for (const f of files) {
    const path = f.newPath ?? f.oldPath ?? "(unknown)";
    changed += f.added.length + f.removed.length;
    for (const p of [f.oldPath, f.newPath]) {
      if (p && policy.failClosedPaths.some((prefix) => p === prefix.replace(/\/$/, "") || p.startsWith(prefix) || p.includes(`/${prefix}`))) {
        problems.push(`${p}: under a fail-closed path`);
      }
    }
    const isTest = policy.isTestFile(f.oldPath ?? path);
    if (isTest && f.newPath === null) problems.push(`${f.oldPath}: test file deleted`);
    if (isTest) {
      const removedTests = f.removed.filter((l) => TEST_DECL_RE.test(l.text)).length;
      const addedTests = f.added.filter((l) => TEST_DECL_RE.test(l.text)).length;
      if (removedTests > addedTests) problems.push(`${path}: ${removedTests - addedTests} test(s) removed`);
    }
    for (const l of f.added) {
      if (SKIP_RE.test(l.text)) problems.push(`${path}:${l.line}: skipped or focused test added`);
      if (DANGER_RE.test(l.text)) problems.push(`${path}:${l.line}: eval, Function, Reflect or __proto__ added`);
    }
  }
  if (changed > policy.maxChangedLines) problems.push(`diff has ${changed} changed lines, cap is ${policy.maxChangedLines}`);
  return problems;
}

export function diffPolicyRung(diffText: string, policy: DiffPolicy = DEFAULT_POLICY): RungResult {
  const problems = checkDiffPolicy(parseUnifiedDiff(diffText), policy);
  return {
    rung: "diff_policy",
    pass: problems.length === 0,
    detail: problems.length === 0 ? "diff policy clean" : problems.join("; "),
    artifactSha256: sha256Hex(diffText),
  };
}
