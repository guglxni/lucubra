/** Rung 4: changed-line coverage, lcov intersected with the diff. */
import type { RungResult } from "../contracts.ts";
import { sha256Hex } from "./artifact.ts";
import { parseUnifiedDiff } from "./diff.ts";

/** file -> line -> hits, from lcov SF/DA records. */
export function parseLcov(text: string): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  let cur: Map<number, number> | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      const file = line.slice(3).replace(/\\/g, "/");
      cur = out.get(file) ?? new Map();
      out.set(file, cur);
    } else if (line.startsWith("DA:") && cur) {
      const [ln, hits] = line.slice(3).split(",");
      const n = Number(ln);
      cur.set(n, (cur.get(n) ?? 0) + Number(hits));
    } else if (line === "end_of_record") {
      cur = null;
    }
  }
  return out;
}

function lookup(lcov: Map<string, Map<number, number>>, path: string): Map<number, number> | undefined {
  const exact = lcov.get(path);
  if (exact) return exact;
  for (const [file, lines] of lcov) if (file.endsWith(`/${path}`)) return lines;
  return undefined;
}

export interface ChangedCoverage {
  changed: number;
  covered: number;
  uncovered: string[];
}

/** C = added lines that lcov instruments; K = those with hits > 0. */
export function changedLineCoverage(diffText: string, lcovText: string): ChangedCoverage {
  const lcov = parseLcov(lcovText);
  let changed = 0;
  let covered = 0;
  const uncovered: string[] = [];
  for (const f of parseUnifiedDiff(diffText)) {
    if (!f.newPath) continue;
    const lines = lookup(lcov, f.newPath);
    if (!lines) continue;
    for (const { line } of f.added) {
      const hits = lines.get(line);
      if (hits === undefined) continue;
      changed++;
      if (hits > 0) covered++;
      else uncovered.push(`${f.newPath}:${line}`);
    }
  }
  return { changed, covered, uncovered };
}

export function coverageRung(diffText: string, lcovText: string): RungResult {
  const c = changedLineCoverage(diffText, lcovText);
  const pass = c.changed === 0 || c.covered === c.changed;
  return {
    rung: "coverage",
    pass,
    detail: pass
      ? `changed-line coverage ${c.covered}/${c.changed}`
      : `changed-line coverage ${c.covered}/${c.changed}; uncovered ${c.uncovered.join(", ")}`,
    artifactSha256: sha256Hex(lcovText),
  };
}
