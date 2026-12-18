/**
 * Queue order (docs/math/04-prioritisation.md):
 *   key = ( -kev, -(epss / cost), -cvss )
 * A zero-cost item (the fast path) ranks above any paid item in its KEV tier.
 */
import type { Finding } from "../contracts.ts";
import type { EpssScore } from "../scout/epss.ts";
import type { KevEntry } from "../scout/kev.ts";

export type AssessPath = "fastpath" | "assess" | "fix";

/** Flat starting estimates in USD, replaced each morning by the running mean from the spend ledger. */
export const DEFAULT_COST_USD: Record<AssessPath, number> = { fastpath: 0, assess: 0.6, fix: 1.5 };

const WORD_SCORES: Record<string, number> = { CRITICAL: 9.5, HIGH: 7.5, MODERATE: 5, MEDIUM: 5, LOW: 2.5 };

/** CVSS-like number from a numeric score string or a GHSA severity word; 0 when unknown. */
export function severityScore(severity: string): number {
  const n = Number(severity);
  if (severity.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 10) return n;
  return WORD_SCORES[severity.trim().toUpperCase()] ?? 0;
}

export interface RankInput {
  finding: Finding;
  path: AssessPath;
  costUsd?: number;
}

export interface RankedItem extends RankInput {
  rank: number;
  kev: boolean;
  epss: number;
  cvss: number;
  cost: number;
  ratio: number;
  reasons: string[];
}

function cvesOf(f: Finding): string[] {
  return [f.id, ...f.aliases].filter((x) => /^CVE-\d{4}-\d+$/.test(x));
}

export function rankFindings(
  items: RankInput[],
  kev: ReadonlyMap<string, KevEntry>,
  epss: ReadonlyMap<string, EpssScore>,
  costs: Record<AssessPath, number> = DEFAULT_COST_USD,
): RankedItem[] {
  const scored = items.map((it) => {
    const cves = cvesOf(it.finding);
    const isKev = it.finding.kev || cves.some((c) => kev.has(c));
    const e = it.finding.epss ?? Math.max(0, ...cves.map((c) => epss.get(c)?.epss ?? 0));
    const cost = it.costUsd ?? costs[it.path];
    const ratio = cost <= 0 ? Number.POSITIVE_INFINITY : e / cost;
    const cvss = severityScore(it.finding.severity);
    const reasons = [
      isKev ? "in CISA KEV" : "not in KEV",
      `EPSS ${e.toFixed(4)}`,
      cost <= 0 ? "no model cost (fast path)" : `estimated $${cost.toFixed(2)} (${it.path})`,
      `severity ${cvss}`,
    ];
    return { ...it, kev: isKev, epss: e, cvss, cost, ratio, reasons };
  });
  scored.sort(
    (a, b) =>
      Number(b.kev) - Number(a.kev) ||
      (a.ratio === b.ratio ? 0 : b.ratio > a.ratio ? 1 : -1) ||
      b.epss - a.epss ||
      b.cvss - a.cvss ||
      a.finding.id.localeCompare(b.finding.id),
  );
  return scored.map((s, i) => ({ ...s, rank: i + 1 }));
}

/** Greedy selection under a budget, compared with the best single item (the half-optimum guarantee). */
export function selectWithinBudget(ranked: RankedItem[], budgetUsd: number): RankedItem[] {
  const greedy: RankedItem[] = [];
  let spent = 0;
  for (const r of ranked) {
    if (spent + r.cost <= budgetUsd) {
      greedy.push(r);
      spent += r.cost;
    }
  }
  const value = (xs: RankedItem[]) => xs.reduce((s, x) => s + x.epss, 0);
  const free = ranked.filter((r) => r.cost <= 0);
  const bestSingle = ranked.filter((r) => r.cost > 0 && r.cost <= budgetUsd).sort((a, b) => b.epss - a.epss)[0];
  if (bestSingle && value([...free, bestSingle]) > value(greedy)) {
    return [...free, bestSingle].sort((a, b) => a.rank - b.rank);
  }
  return greedy;
}
