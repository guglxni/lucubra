/**
 * The night, report and plug-test commands.
 */
import { spawn, execFileSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPrivateKey } from "../audit/dsse.ts";
import { EvidenceLog } from "../audit/log.ts";
import { consistencyProof, fromHex, verifyConsistency } from "../audit/merkle.ts";
import { verifyLog } from "../audit/verify.ts";
import { loadKev } from "../scout/kev.ts";
import { loadEpssForCves } from "../scout/epss.ts";
import { runOsvScanner } from "../scout/osv.ts";
import { runNight, scoutFromFile, type NightConfig, type NightDeps, type NightSummary } from "../night.ts";
import { writeReport } from "../report/morning.ts";
import { tirionReady } from "../tirion/headless.ts";

export function today(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * The date a night is filed under: the UTC date six hours earlier, so a night
 * that starts at 1 AM IST (19:30 UTC) and runs past UTC midnight keeps one
 * date, and a process restarted mid-night resumes the same night.
 */
export function nightDate(now = new Date()): string {
  return new Date(now.getTime() - 6 * 3600_000).toISOString().slice(0, 10);
}

export function loadConfig(path: string): NightConfig {
  const raw = JSON.parse(readFileSync(path, "utf8")) as NightConfig;
  for (const k of ["repoUrl", "product", "author", "target", "vexFile"] as const) if (!raw[k]) throw new Error(`${path}: missing ${k}`);
  return { ...raw, budgetUsd: raw.budgetUsd ?? 2 };
}

function keyPath(given: string | undefined): string {
  return given ?? process.env["LUCUBRA_KEY"] ?? join(homedir(), ".lucubra", "lucubra.key");
}

export async function nightCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string", default: "." },
      config: { type: "string", default: "lucubra.config.json" },
      key: { type: "string" },
      "osv-json": { type: "string" },
      date: { type: "string" },
      hours: { type: "string", default: "0" },
      "interval-min": { type: "string", default: "30" },
      "budget-usd": { type: "string" },
      tirion: { type: "string", default: "auto" },
      offline: { type: "boolean", default: false },
      pull: { type: "boolean", default: false },
      "pause-in": { type: "string" },
      "jelly-bin": { type: "string" },
      fix: { type: "string", default: "local" },
    },
    strict: true,
  });
  const root = resolve(values.root!);
  const config = loadConfig(join(root, values.config!));
  if (values["budget-usd"]) config.budgetUsd = Number(values["budget-usd"]);
  const kp = keyPath(values.key);
  if (!existsSync(kp)) {
    console.error(`no signing key at ${kp}; make one with docs/SETUP.md section 8 or pass --key`);
    return 2;
  }
  const privateKey = loadPrivateKey(readFileSync(kp, "utf8"));
  const tirion = values.tirion as NightDeps["tirion"];
  if (!["off", "auto", "on"].includes(tirion)) { console.error("--tirion is off, auto or on"); return 2; }
  const cacheDir = join(root, ".cache");
  const date = values.date ?? nightDate();
  const targetDir = join(root, config.target.dir);
  const jellyBin = values["jelly-bin"] ?? process.env["LUCUBRA_JELLY"];
  const fix = values.fix as "off" | "local" | "pr";
  if (!["off", "local", "pr"].includes(fix)) { console.error("--fix is off, local or pr"); return 2; }
  const gh = /github\.com\/([^/]+)\/([^/#?]+)/.exec(config.repoUrl);
  const deps: NightDeps = {
    root,
    config,
    privateKey,
    publicKey: createPublicKey(privateKey),
    now: () => new Date(),
    scout: values["osv-json"] ? scoutFromFile(resolve(values["osv-json"])) : async () => runOsvScanner(targetDir),
    kev: values.offline ? async () => new Map() : () => loadKev(cacheDir, date),
    epss: values.offline ? async () => new Map() : (cves) => loadEpssForCves(cves, cacheDir, date),
    tirion,
    tirionReady: () => tirionReady(),
    ...(jellyBin ? { bins: { jelly: jellyBin } } : {}),
    fix,
    ...(gh ? { github: { owner: gh[1]!, repo: gh[2]!.replace(/\.git$/, "") } } : {}),
    ...(values["osv-json"] ? {} : { scanBranch: async (dir: string) => runOsvScanner(dir).findings }),
    ...(values["pause-in"] ? { pauseInStep: values["pause-in"] } : {}),
  };
  const res = await runNight(deps, {
    date,
    hours: Number(values.hours),
    intervalMin: Number(values["interval-min"]),
    ...(values.pull ? { pull: () => { execFileSync("git", ["pull", "--ff-only"], { cwd: root, stdio: "ignore" }); } } : {}),
  });
  const last = res.cycles.at(-1);
  if (!last?.summary) {
    console.error(`night ${res.runId}: last cycle did not finish; see runs/${date}.jsonl`);
    return 1;
  }
  const s = last.summary;
  const n = (d: string) => s.findings.filter((f) => f.decision === d).length;
  console.log(`night ${date}: ${res.cycles.length} cycle(s); ${n("not_affected")} not affected, ${n("affected")} affected, ${n("under_investigation")} under investigation; log ${s.verify.ok ? "verifies" : "FAILS"} at ${s.treeHead?.size ?? 0} leaves; report/${date}.md`);
  return s.verify.ok ? 0 : 1;
}

/** Rebuild report/<date>.md and .html from the night's journaled summary in the run log. */
export function reportCommand(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { root: { type: "string", default: "." }, date: { type: "string" } }, strict: true });
  const root = resolve(values.root!);
  const date = values.date ?? nightDate();
  const file = join(root, "runs", `${date}.summary.json`);
  if (!existsSync(file)) {
    console.error(`no summary for ${date} at runs/${date}.summary.json; run lucubra night first`);
    return 1;
  }
  const files = writeReport(root, JSON.parse(readFileSync(file, "utf8")) as NightSummary);
  console.log(files.join("\n"));
  return 0;
}

function leafCount(root: string): number {
  return new EvidenceLog(root).leaves().length;
}

/**
 * plug-test (PLAN T-036): start a night, kill it with SIGKILL inside the record
 * step after its leaves are written, start it again, and check that it
 * finished, wrote no duplicate leaf, and that the log still verifies and the
 * tree heads are consistent.
 */
export async function plugTestCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string", default: "." },
      key: { type: "string" },
      "osv-json": { type: "string" },
      date: { type: "string" },
      step: { type: "string", default: "record" },
      offline: { type: "boolean", default: false },
    },
    strict: true,
  });
  const root = resolve(values.root!);
  const bin = resolve(join(import.meta.dirname, "..", "..", "bin", "lucubra.ts"));
  const date = values.date ?? nightDate();
  const common = ["night", "--root", root, "--date", date, "--tirion", "off", "--fix", "off", ...(values.key ? ["--key", values.key] : []), ...(values["osv-json"] ? ["--osv-json", resolve(values["osv-json"])] : []), ...(values.offline ? ["--offline"] : [])];
  const before = existsSync(join(root, "evidence")) ? leafCount(root) : 0;
  const headsBefore = existsSync(join(root, "evidence")) ? new EvidenceLog(root).treeHeads() : [];

  console.log(`plug-test: starting a night and killing it inside the ${values.step} step`);
  const killed = await new Promise<{ pid: number; code: number | null; signal: NodeJS.Signals | null }>((done) => {
    const child = spawn(process.execPath, [bin, ...common, "--pause-in", values.step!], { cwd: root, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => {
      err += d;
      if (err.includes(`pausing inside step ${values.step}`)) child.kill("SIGKILL");
    });
    child.on("exit", (code, signal) => done({ pid: child.pid ?? -1, code, signal }));
  });
  if (killed.signal !== "SIGKILL") {
    console.log(`FAIL: the night ended on its own (exit ${killed.code}) before reaching ${values.step}`);
    return 1;
  }
  const midLeaves = leafCount(root);
  console.log(`plug-test: killed pid ${killed.pid} with SIGKILL; ${midLeaves - before} leaf/leaves were written before the kill`);

  const restart = await new Promise<number | null>((done) => {
    const child = spawn(process.execPath, [bin, ...common], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code) => done(code));
  });
  const log = new EvidenceLog(root);
  const leaves = log.leaves();
  const hashes = new Set(leaves.map((l) => Buffer.from(l.leafHash).toString("hex")));
  const failures: string[] = [];
  if (restart !== 0) failures.push(`the restarted night exited ${restart}`);
  if (hashes.size !== leaves.length) failures.push(`${leaves.length - hashes.size} duplicate leaf/leaves`);
  if (leaves.length !== midLeaves) failures.push(`the restart wrote ${leaves.length - midLeaves} more leaf/leaves for the same answers`);
  const pub = loadPublicKeyFromRoot(root, values.key);
  const v = verifyLog(root, [pub]);
  if (!v.ok) failures.push(...v.failures.map((f) => `verify: ${f}`));
  const heads = log.treeHeads();
  const prev = headsBefore.at(-1);
  const last = heads.at(-1);
  if (prev && last && prev.size > 0 && prev.size <= last.size) {
    const proof = consistencyProof(prev.size, leaves.slice(0, last.size).map((l) => l.leafHash));
    if (!verifyConsistency(prev.size, last.size, fromHex(prev.rootHash), fromHex(last.rootHash), proof)) failures.push("tree heads before and after the kill are not consistent");
  }
  const journalFiles = existsSync(join(root, ".omega")) ? readdirSync(join(root, ".omega")) : [];
  if (failures.length) {
    console.log(`FAIL\n  ${failures.join("\n  ")}`);
    return 1;
  }
  console.log(`PASS: resumed after SIGKILL, ${leaves.length} leaves, no duplicates, log verifies${prev && last ? `, consistent from size ${prev.size} to ${last.size}` : ""} (journal: ${journalFiles.filter((f) => f.endsWith(".sqlite")).join(", ")})`);
  return 0;
}

function loadPublicKeyFromRoot(root: string, key: string | undefined) {
  const pubFile = join(root, "keys", "lucubra.pub");
  const kp = keyPath(key);
  if (existsSync(kp)) return createPublicKey(loadPrivateKey(readFileSync(kp, "utf8")));
  return createPublicKey(readFileSync(pubFile, "utf8"));
}
