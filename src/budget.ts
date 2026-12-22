/**
 * Spend ledger for the night (PLAN T-030). Omega's createSpendBudgetLedger
 * prices model calls made through Omega providers; Lucubra's spend is Tirion
 * runs, which report their own usage, so this ledger records those amounts and
 * refuses new work once the cap would be passed. The state is plain JSON so it
 * can be journaled and replayed.
 */
export interface LedgerEntry { step: string; usd: number; note: string }
export interface LedgerState { capUsd: number; entries: LedgerEntry[] }

export class BudgetLedger {
  readonly capUsd: number;
  private readonly entries: LedgerEntry[];

  constructor(state: LedgerState) {
    if (!(state.capUsd >= 0)) throw new Error("budget cap must be zero or more");
    this.capUsd = state.capUsd;
    this.entries = [...state.entries];
  }

  spent(): number {
    return this.entries.reduce((s, e) => s + e.usd, 0);
  }

  remaining(): number {
    return Math.max(0, this.capUsd - this.spent());
  }

  /** True when an estimated cost still fits under the cap. */
  fits(estimateUsd: number): boolean {
    return this.spent() + estimateUsd <= this.capUsd + 1e-9;
  }

  record(step: string, usd: number, note: string): void {
    if (!(usd >= 0)) throw new Error("spend must be zero or more");
    this.entries.push({ step, usd, note });
  }

  state(): LedgerState {
    return { capUsd: this.capUsd, entries: [...this.entries] };
  }
}

/** Dollar cost from a Tirion result-json usage block, if it reports one. */
export function usdFromTirionUsage(usage: Record<string, unknown> | undefined): number | null {
  if (!usage) return null;
  for (const k of ["usd", "cost_usd", "total_usd", "costUsd"]) {
    const v = usage[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  // Tirion 0.6: usage.session.estimated_usd_micros, its own estimate from public model prices.
  const session = usage["session"];
  if (session && typeof session === "object") {
    const micros = (session as Record<string, unknown>)["estimated_usd_micros"];
    if (typeof micros === "number" && Number.isFinite(micros) && micros >= 0) return micros / 1e6;
  }
  return null;
}
