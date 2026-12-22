/**
 * Tracer oracle (PLAN T-013): Jelly call-graph reachability. Builds Jelly's
 * vulnerability input from the finding and the curated entry points, runs
 * Jelly once for all findings, and reads --matches-file.
 *
 * Checked on 22 Dec 2026 with @cs-au-dk/jelly 0.13.0: `call <lodash>.template`
 * matches both `_.template(...)` and `import { template } from "lodash"`.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OracleVerdict, parseHandOff, type Finding } from "../contracts.ts";
import { symbolsFor } from "../scout/symbols.ts";
import { defaultExec, type Exec } from "../util/exec.ts";
import { repoPath } from "../util/paths.ts";

/** The pinned devDependency, if installed; otherwise whatever `jelly` is on PATH. */
export const JELLY_BIN = (() => {
  const local = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "node_modules", ".bin", "jelly");
  return existsSync(local) ? local : "jelly";
})();

export interface JellyVulnerability {
  osv: { id: string; affected: { package: { name: string; ecosystem: "npm" }; ranges: { type: "SEMVER"; events: Record<string, string>[] }[] }[] };
  patterns: string[];
}

export function jellyPatterns(pkg: string, entryPoints: readonly string[]): string[] {
  return entryPoints.map((e) => (e === "default" ? `call <${pkg}>` : `call <${pkg}>.${e}`));
}

/** One Jelly input entry per finding that has curated entry points. */
export function jellyInput(findings: readonly Finding[]): { input: JellyVulnerability[]; covered: Set<string> } {
  const input: JellyVulnerability[] = [];
  const covered = new Set<string>();
  for (const f of findings) {
    const sym = symbolsFor(f.id, f.aliases);
    if (!sym || !f.package || sym.package !== f.package.name) continue;
    const events: Record<string, string>[] = [{ introduced: "0" }, f.fixedVersion ? { fixed: f.fixedVersion } : { last_affected: f.package.version }];
    input.push({
      osv: { id: f.id, affected: [{ package: { name: f.package.name, ecosystem: "npm" }, ranges: [{ type: "SEMVER", events }] }] },
      patterns: jellyPatterns(sym.package, sym.entryPoints),
    });
    covered.add(f.id);
  }
  return { input, covered };
}

export interface JellyRun {
  ok: boolean;
  matches: Record<string, string[]>;
  reportSha256: string | null;
  error?: string;
}

export function parseJellyMatches(text: string): Record<string, string[]> {
  const raw = JSON.parse(text) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("jelly matches file is not an object");
  const out: Record<string, string[]> = {};
  for (const [id, locs] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(locs) || !locs.every((l) => typeof l === "string")) throw new Error(`jelly matches for ${id} are not a list of locations`);
    out[id] = locs as string[];
  }
  return out;
}

export async function runJelly(opts: {
  targetDir: string;
  entry: string;
  findings: readonly Finding[];
  workDir: string;
  bin?: string;
  exec?: Exec;
  timeoutMs?: number;
}): Promise<JellyRun & { covered: Set<string> }> {
  const { input, covered } = jellyInput(opts.findings);
  if (input.length === 0) return { ok: true, matches: {}, reportSha256: null, covered };
  mkdirSync(opts.workDir, { recursive: true });
  const vulnsFile = join(opts.workDir, "jelly-vulns.json");
  const matchesFile = join(opts.workDir, "jelly-matches.json");
  writeFileSync(vulnsFile, JSON.stringify(input, null, 2));
  const exec = opts.exec ?? defaultExec;
  const r = await exec(opts.bin ?? JELLY_BIN, ["-v", vulnsFile, "--matches-file", matchesFile, opts.entry], { cwd: opts.targetDir, timeoutMs: opts.timeoutMs ?? 10 * 60_000 });
  if (r.spawnError) return { ok: false, matches: {}, reportSha256: null, error: `jelly did not start: ${r.spawnError}`, covered };
  if (r.code !== 0) return { ok: false, matches: {}, reportSha256: null, error: `jelly exited ${r.code}: ${r.stderr.slice(-300)}`, covered };
  try {
    const text = readFileSync(matchesFile, "utf8");
    return { ok: true, matches: parseJellyMatches(text), reportSha256: createHash("sha256").update(text).digest("hex"), covered };
  } catch (e) {
    return { ok: false, matches: {}, reportSha256: null, error: `jelly matches unreadable: ${(e as Error).message}`, covered };
  }
}

export function jellyVerdict(f: Finding, run: JellyRun & { covered: Set<string> }, ctx: { baseSha: string; now: Date; root?: string }): OracleVerdict {
  const base = { oracle: "jelly" as const, kind: "static_analysis" as const, observedAt: ctx.now.toISOString(), baseSha: ctx.baseSha };
  let v: Omit<OracleVerdict, keyof typeof base>;
  if (!run.covered.has(f.id)) v = { verdict: "unknown", evidenceRef: "jelly:no-entry-points", detail: "no curated entry points for this advisory" };
  else if (!run.ok) v = { verdict: "unknown", evidenceRef: "jelly:error", detail: run.error ?? "jelly failed" };
  else {
    const locs = run.matches[f.id] ?? [];
    const ref = `jelly:sha256:${run.reportSha256}`;
    v = locs.length
      ? { verdict: "reachable", evidenceRef: ref, detail: `call graph reaches it at ${locs.slice(0, 3).map((l) => repoPath(l, ctx.root)).join(", ")}` }
      : { verdict: "not_reachable", evidenceRef: ref, detail: "no call-graph path from the entry module to the vulnerable functions" };
  }
  return parseHandOff(OracleVerdict, { ...base, ...v }, "oracle.jelly");
}
