/** Runs rungs in order; the first failure stops the ladder (DESIGN section 5). */
import { RungResult, parseHandOff, type RungName } from "../contracts.ts";

export type Rung = { name: RungName; run: () => Promise<RungResult> | RungResult };

export interface LadderOutcome {
  passed: boolean;
  results: RungResult[];
  stoppedAt: RungName | null;
}

export async function runLadder(rungs: Rung[]): Promise<LadderOutcome> {
  const results: RungResult[] = [];
  for (const r of rungs) {
    let result: RungResult;
    try {
      result = parseHandOff(RungResult, await r.run(), `ladder.${r.name}`);
      if (result.rung !== r.name) result = { rung: r.name, pass: false, detail: `rung reported as ${result.rung}` };
    } catch (err) {
      result = { rung: r.name, pass: false, detail: `rung error: ${err instanceof Error ? err.message : String(err)}` };
    }
    results.push(result);
    if (!result.pass) return { passed: false, results, stoppedAt: r.name };
  }
  return { passed: true, results, stoppedAt: null };
}
