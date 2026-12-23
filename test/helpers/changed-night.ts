import type { FindingRow } from "../../src/night.ts";
import { readShift, type ShiftFacts } from "../../src/report/shift.ts";

/** Three checks say the code cannot be reached and Tirion says it can. */
export const splitVote: FindingRow["oracles"] = [
  { oracle: "jelly", kind: "static_analysis", verdict: "not_reachable", detail: "no match", evidenceRef: "jelly:1" },
  { oracle: "probe", kind: "execution", verdict: "not_reachable", detail: "no call", evidenceRef: "probe:1" },
  { oracle: "refuter", kind: "static_analysis", verdict: "not_reachable", detail: "no hit", evidenceRef: "refuter:1" },
  { oracle: "tirion_refuter", kind: "model_judge", verdict: "reachable", detail: "route reaches it", evidenceRef: "tirion:1" },
];

/** A run log where one advisory is cleared at 7:40 PM UTC and becomes affected at 9:50 PM, on a new commit. */
export function flippedShift(id: string, movedTo: string): ShiftFacts {
  const cycle = (ts: string, number: number, baseSha: string, decision: string) =>
    JSON.stringify({ ts, event: "cycle.end", cycle: number, baseSha, decisions: { [id]: decision } });
  return readShift([
    cycle("2026-12-22T19:40:00.000Z", 0, "aaaaaaa1111111", "not_affected"),
    cycle("2026-12-22T21:50:00.000Z", 1, movedTo, "affected"),
  ].join("\n"));
}
