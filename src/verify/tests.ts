/**
 * Rungs 2 and 3 from Vitest's JSON reporter (`vitest run --reporter=json`).
 * The runner is injected so tests never spawn a real process.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { RungResult } from "../contracts.ts";
import { sha256Hex } from "./artifact.ts";
import { byCodeUnit } from "../util/order.ts";

/** The repo's own Vitest CLI, run by this Node binary instead of npx through PATH. */
export const VITEST_ENTRY = fileURLToPath(new URL("../../node_modules/vitest/vitest.mjs", import.meta.url));

export const VitestJson = z.object({
  numTotalTests: z.number().int(),
  numPassedTests: z.number().int(),
  numFailedTests: z.number().int(),
  success: z.boolean(),
  testResults: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      assertionResults: z.array(z.object({ fullName: z.string(), status: z.string() })),
    }),
  ),
});
export type VitestJson = z.infer<typeof VitestJson>;

/** Runs vitest in `cwd` (optionally on some files) and returns the raw JSON text. */
export type VitestRunner = (cwd: string, files: string[]) => Promise<string>;

export const defaultVitestRunner: VitestRunner = (cwd, files) =>
  new Promise((resolve, reject) => {
    execFile(process.execPath, [VITEST_ENTRY, "run", "--reporter=json", ...files], { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      // Vitest exits 1 when tests fail; the JSON is still on stdout.
      if (stdout.trim().startsWith("{")) resolve(stdout);
      else reject(err ?? new Error("vitest produced no JSON"));
    });
  });

export function parseVitestJson(text: string): VitestJson {
  return VitestJson.parse(JSON.parse(text));
}

const allPass = (r: VitestJson) => r.success && r.numFailedTests === 0 && r.numTotalTests > 0;

export async function suiteRung(cwd: string, run: VitestRunner = defaultVitestRunner): Promise<RungResult> {
  const raw = await run(cwd, []);
  const r = parseVitestJson(raw);
  return {
    rung: "suite",
    pass: allPass(r),
    detail: `${r.numPassedTests}/${r.numTotalTests} passed${r.numFailedTests ? `, ${r.numFailedTests} failed` : ""}`,
    artifactSha256: sha256Hex(raw),
  };
}

/** fail(t_r, base) and pass(t_r, patched), with the probe hidden from the Fixer. */
export async function reproRung(
  baseDir: string,
  branchDir: string,
  probeFiles: string[],
  run: VitestRunner = defaultVitestRunner,
): Promise<RungResult> {
  const baseRaw = await run(baseDir, probeFiles);
  const branchRaw = await run(branchDir, probeFiles);
  const base = parseVitestJson(baseRaw);
  const branch = parseVitestJson(branchRaw);
  const failsOnBase = base.numFailedTests > 0;
  const passesOnBranch = allPass(branch);
  const problems: string[] = [];
  if (!failsOnBase) problems.push("probe does not fail on the base commit");
  if (!passesOnBranch) problems.push("probe does not pass on the branch");
  return {
    rung: "repro",
    pass: problems.length === 0,
    detail: problems.length ? problems.join("; ") : "probe fails on base and passes on branch",
    artifactSha256: sha256Hex(baseRaw + "\n" + branchRaw),
  };
}

/** Dependency upgrades: the advisory is gone and nothing new appeared. */
export function upgradeReproRung(advisoryId: string, before: string[], after: string[]): RungResult {
  const was = new Set(before);
  const problems: string[] = [];
  if (after.includes(advisoryId)) problems.push(`${advisoryId} still reported on the branch`);
  const added = after.filter((id) => !was.has(id));
  if (added.length) problems.push(`new advisories: ${added.join(", ")}`);
  return {
    rung: "repro",
    pass: problems.length === 0,
    detail: problems.length ? problems.join("; ") : `${advisoryId} gone, no new advisories`,
    artifactSha256: sha256Hex(JSON.stringify({ advisoryId, before: [...before].sort(byCodeUnit), after: [...after].sort(byCodeUnit) })),
  };
}
