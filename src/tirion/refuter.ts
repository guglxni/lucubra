/**
 * Model refuter through Tirion (PLAN T-033). Runs only when Tirion is signed
 * in. It can only veto: a refutation fails the claim, a failure to refute adds
 * one more cleared refuter. Its output is parsed against a schema; anything
 * else counts as "unknown".
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { OracleVerdict, parseHandOff, type Finding } from "../contracts.ts";
import { symbolsFor } from "../scout/symbols.ts";
import { usdFromTirionUsage } from "../budget.ts";
import type { Exec } from "../util/exec.ts";
import { fillTemplate, lastJson, runTirion } from "./headless.ts";

const RefuterAnswer = z.object({ refuted: z.boolean(), counterexample: z.string().nullable(), checked: z.array(z.string()) });

export async function tirionRefuterVerdict(opts: {
  finding: Finding;
  claim: { status: string; justification: string; impactStatement: string; evidenceIds: string[] };
  repo: string;
  baseSha: string;
  targetDir: string;
  promptsDir: string;
  outDir: string;
  now: () => Date;
  exec?: Exec;
}): Promise<{ verdict: OracleVerdict; sessionId?: string; usd: number | null }> {
  const f = opts.finding;
  const sym = symbolsFor(f.id, f.aliases);
  const prompt = fillTemplate(readFileSync(join(opts.promptsDir, "refuter.md"), "utf8"), {
    advisoryId: f.id,
    repo: opts.repo,
    baseSha7: opts.baseSha.slice(0, 7),
    status: opts.claim.status,
    justification: opts.claim.justification,
    impactStatement: opts.claim.impactStatement,
    evidenceIds: opts.claim.evidenceIds.join(", "),
    symbol: sym ? sym.entryPoints.map((e) => `${sym.package}.${e}`).join(", ") : "(unknown)",
    package: f.package?.name ?? "(unknown)",
    argument: "the arguments of those functions",
  });
  const run = await runTirion({ prompt, promptName: `refuter-${f.id}-${opts.baseSha.slice(0, 7)}`, cwd: opts.targetDir, outDir: opts.outDir, timeoutSec: 600, access: "read", ...(opts.exec ? { exec: opts.exec } : {}) });
  const base = { oracle: "tirion_refuter" as const, kind: "model_judge" as const, observedAt: opts.now().toISOString(), baseSha: opts.baseSha };
  const sessionId = run.result?.session_id;
  const usd = usdFromTirionUsage(run.result?.usage);
  if (!run.ok) {
    return { verdict: parseHandOff(OracleVerdict, { ...base, verdict: "unknown", evidenceRef: "tirion:refuter:failed", detail: run.error ?? "tirion run failed" }, "oracle.tirion-refuter"), ...(sessionId ? { sessionId } : {}), usd };
  }
  let answer: z.infer<typeof RefuterAnswer>;
  try { answer = RefuterAnswer.parse(lastJson(run.lastMessage)); } catch (e) {
    return { verdict: parseHandOff(OracleVerdict, { ...base, verdict: "unknown", evidenceRef: "tirion:refuter:unparsed", detail: `answer not in the expected shape: ${(e as Error).message}` }, "oracle.tirion-refuter"), ...(sessionId ? { sessionId } : {}), usd };
  }
  return {
    verdict: parseHandOff(OracleVerdict, {
      ...base,
      verdict: answer.refuted ? "reachable" : "not_reachable",
      evidenceRef: `tirion:session:${sessionId ?? "unknown"}`,
      detail: answer.refuted ? `refuted: ${answer.counterexample ?? "no detail"}` : `failed to refute after checking ${answer.checked.slice(0, 4).join("; ")}`,
    }, "oracle.tirion-refuter"),
    ...(sessionId ? { sessionId } : {}),
    usd,
  };
}
