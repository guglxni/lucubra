/**
 * Rung 5: mutation score on changed ranges from a Stryker JSON report
 * (mutation-testing-report-schema). Score follows Stryker's own definition:
 * detected = Killed + Timeout; valid = detected + Survived + NoCoverage.
 */
import { z } from "zod";
import type { RungResult } from "../contracts.ts";
import { sha256Hex } from "./artifact.ts";

const Pos = z.object({ line: z.number().int(), column: z.number().int() });
const Mutant = z.object({
  id: z.string(),
  mutatorName: z.string(),
  status: z.enum(["Killed", "Survived", "NoCoverage", "CompileError", "RuntimeError", "Timeout", "Ignored", "Pending"]),
  location: z.object({ start: Pos, end: Pos }),
  killedBy: z.array(z.string()).optional(),
  replacement: z.string().optional(),
});
export const StrykerReport = z.object({
  schemaVersion: z.string(),
  thresholds: z.object({ high: z.number(), low: z.number(), break: z.number().nullable().optional() }),
  files: z.record(z.string(), z.object({ language: z.string(), mutants: z.array(Mutant) })),
});
export type StrykerReport = z.infer<typeof StrykerReport>;

export interface MutationScore {
  killed: number;
  timeout: number;
  survived: number;
  noCoverage: number;
  score: number;
  survivors: string[];
}

export function mutationScore(report: StrykerReport): MutationScore {
  let killed = 0, timeout = 0, survived = 0, noCoverage = 0;
  const survivors: string[] = [];
  for (const [file, { mutants }] of Object.entries(report.files)) {
    for (const m of mutants) {
      if (m.status === "Killed") killed++;
      else if (m.status === "Timeout") timeout++;
      else if (m.status === "Survived" || m.status === "NoCoverage") {
        if (m.status === "Survived") survived++; else noCoverage++;
        survivors.push(`${file}:${m.location.start.line} ${m.mutatorName} (${m.status})`);
      }
    }
  }
  const valid = killed + timeout + survived + noCoverage;
  return { killed, timeout, survived, noCoverage, score: valid === 0 ? 100 : (100 * (killed + timeout)) / valid, survivors };
}

export interface MutationRungOptions {
  /** Overrides the report's thresholds.break. */
  breakAt?: number;
  /** The mutant that removes the security guard; it must be killed by a probe test. */
  guardMutantId?: string;
  probeTestIds?: string[];
}

export function mutationRung(reportJson: string, opts: MutationRungOptions = {}): RungResult {
  const report = StrykerReport.parse(JSON.parse(reportJson));
  const s = mutationScore(report);
  const breakAt = opts.breakAt ?? report.thresholds.break ?? 0;
  const problems: string[] = [];
  if (s.score < breakAt) problems.push(`score ${s.score.toFixed(1)} below break ${breakAt}`);
  if (opts.guardMutantId) {
    const guard = Object.values(report.files).flatMap((f) => f.mutants).find((m) => m.id === opts.guardMutantId);
    if (!guard) problems.push(`guard mutant ${opts.guardMutantId} not in report`);
    else if (guard.status !== "Killed") problems.push(`guard mutant ${guard.id} ${guard.status}`);
    else if (opts.probeTestIds && !guard.killedBy?.some((t) => opts.probeTestIds!.includes(t))) {
      problems.push(`guard mutant ${guard.id} not killed by the probe`);
    }
  }
  // Survivors alone do not fail the rung; rung 6 gets them as its input.
  const notes = s.survivors.length ? [...problems, `survivors: ${s.survivors.join(", ")}`] : problems;
  return {
    rung: "mutation",
    pass: problems.length === 0,
    detail: `score ${s.score.toFixed(1)} (break ${breakAt})${notes.length ? "; " + notes.join("; ") : ""}`,
    artifactSha256: sha256Hex(reportJson),
  };
}
