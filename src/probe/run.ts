/**
 * Probe oracle (PLAN T-014): write one probe per finding that has curated entry
 * points, run them together with Vitest rooted at the target app, and turn each
 * result into an OracleVerdict. A probe that fails reached the vulnerable code.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OracleVerdict, parseHandOff, type Finding } from "../contracts.ts";
import { symbolsFor } from "../scout/symbols.ts";
import { defaultExec, type Exec } from "../util/exec.ts";
import { DEFAULT_PAYLOADS, probeSource, relImport, sourceLiterals } from "./generate.ts";

const LUCUBRA_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const VITEST_BIN = join(LUCUBRA_ROOT, "node_modules", ".bin", "vitest");

export interface ProbeTarget {
  dir: string;
  routesModule: string;
  routesExport: string;
}

export interface ProbeOutcome {
  advisoryId: string;
  status: "reached" | "not_reached" | "error" | "skipped";
  hits: string[];
  calls: number;
  resultFile?: string;
  resultSha256?: string;
  detail: string;
}

export function probeDir(target: ProbeTarget): string {
  return join(target.dir, ".lucubra", "probes");
}

export function writeProbes(target: ProbeTarget, findings: readonly Finding[]): { files: Map<string, string>; skipped: string[] } {
  const dir = probeDir(target);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const values = [...sourceLiterals(target.dir), ...DEFAULT_PAYLOADS];
  const files = new Map<string, string>();
  const skipped: string[] = [];
  for (const f of findings) {
    const sym = symbolsFor(f.id, f.aliases);
    if (!sym || !f.package || sym.package !== f.package.name) { skipped.push(f.id); continue; }
    const file = join(dir, `${f.id}.test.ts`);
    writeFileSync(file, probeSource({
      advisoryId: f.id,
      pkg: sym.package,
      entryPoints: sym.entryPoints,
      routesImport: relImport(dir, join(target.dir, target.routesModule)),
      routesExport: target.routesExport,
      values,
      resultFile: join(dir, `${f.id}.result.json`),
    }));
    files.set(f.id, file);
  }
  return { files, skipped };
}

export async function runProbes(given: ProbeTarget, findings: readonly Finding[], opts: { exec?: Exec; vitestBin?: string; timeoutMs?: number } = {}): Promise<Map<string, ProbeOutcome>> {
  // Vitest finds no test files when its root is reached through a symlink, such as macOS's /var temp folder.
  const target: ProbeTarget = { ...given, dir: realpathSync(given.dir) };
  const { files, skipped } = writeProbes(target, findings);
  const out = new Map<string, ProbeOutcome>();
  for (const id of skipped) out.set(id, { advisoryId: id, status: "skipped", hits: [], calls: 0, detail: "no curated entry points for this advisory" });
  if (files.size === 0) return out;
  const exec = opts.exec ?? defaultExec;
  const report = join(probeDir(target), "vitest.json");
  const r = await exec(opts.vitestBin ?? VITEST_BIN, ["run", "--root", target.dir, "--reporter=json", "--outputFile", report, ...[...files.values()]], { cwd: target.dir, timeoutMs: opts.timeoutMs ?? 10 * 60_000 });
  const entryPoints = new Map<string, string[]>();
  for (const f of findings) {
    const sym = symbolsFor(f.id, f.aliases);
    if (sym && f.package && sym.package === f.package.name) entryPoints.set(f.id, sym.entryPoints);
  }
  for (const [id, file] of files) {
    const resultFile = file.replace(/\.test\.ts$/, ".result.json");
    if (r.spawnError) { out.set(id, { advisoryId: id, status: "error", hits: [], calls: 0, detail: `vitest did not start: ${r.spawnError}` }); continue; }
    if (!existsSync(resultFile)) { out.set(id, { advisoryId: id, status: "error", hits: [], calls: 0, detail: `probe wrote no result (vitest exit ${r.code})` }); continue; }
    const text = readFileSync(resultFile, "utf8");
    const res = JSON.parse(text) as { hits?: string[]; calls?: number; blind?: string[] };
    const hits = Array.isArray(res.hits) ? res.hits.map(String) : [];
    const calls = typeof res.calls === "number" ? res.calls : 0;
    const blind = Array.isArray(res.blind) ? res.blind.map(String) : null;
    const named = blind ?? entryPoints.get(id) ?? [];
    // A probe that could not see every entry point is an error, never evidence.
    let status: ProbeOutcome["status"];
    let detail: string;
    if (hits.length) {
      status = "reached";
      detail = `reached ${hits.join(", ")} within ${calls} generated calls`;
    } else if (blind === null || blind.length > 0) {
      status = "error";
      detail = blind === null
        ? `probe did not report instrumentation; blind entry points: ${named.join(", ") || "unknown"}`
        : `probe was blind to entry point(s): ${blind.join(", ")}`;
    } else {
      status = "not_reached";
      detail = `not reached in ${calls} generated calls across every route`;
    }
    out.set(id, {
      advisoryId: id,
      status,
      hits,
      calls,
      resultFile,
      resultSha256: createHash("sha256").update(text).digest("hex"),
      detail,
    });
  }
  return out;
}

export function probeVerdict(f: Finding, outcome: ProbeOutcome | undefined, ctx: { baseSha: string; now: Date }): OracleVerdict {
  // An advisory can also name a package its curated entry points do not belong to.
  const curated = symbolsFor(f.id, f.aliases);
  const other = curated !== null && curated.package !== f.package?.name;
  const o = !outcome || other ? { status: "skipped", detail: other ? "no curated entry points for this package" : "not probed", resultSha256: undefined } as const : outcome;
  const verdict = o.status === "reached" ? "reachable" : o.status === "not_reached" ? "not_reachable" : "unknown";
  return parseHandOff(OracleVerdict, {
    oracle: "probe",
    kind: "execution",
    verdict,
    evidenceRef: o.resultSha256 ? `probe:sha256:${o.resultSha256}` : `probe:${o.status}`,
    detail: o.detail,
    observedAt: ctx.now.toISOString(),
    baseSha: ctx.baseSha,
  }, "oracle.probe");
}
