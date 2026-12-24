/**
 * The night, report and plug-test commands.
 */
import { spawn, execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPrivateKey, loadPublicKey } from "../audit/dsse.ts";
import { EvidenceLog } from "../audit/log.ts";
import { consistencyProof, fromHex, verifyConsistency } from "../audit/merkle.ts";
import { verifyLog } from "../audit/verify.ts";
import { loadKev } from "../scout/kev.ts";
import { loadEpssForCves } from "../scout/epss.ts";
import { runOsvScanner } from "../scout/osv.ts";
import { runNight, scoutFromFile, DURABLE_STEP_IDS, RunLog, type NightConfig, type NightDeps, type NightSummary } from "../night.ts";
import { beliefAsOf, beliefHistory, openBeliefs, rebuildFromLog } from "../memory/beliefs.ts";
import { createSerialQueue } from "../trigger/queue.ts";
import { createWebhookServer, type SonarAnalysis } from "../trigger/webhook.ts";
import { writeReport } from "../report/morning.ts";
import { deliverReport, readTelegramCredentials, redactErrorText, telegramCredentialsPath } from "../deliver/telegram.ts";
import { tirionReady } from "../tirion/headless.ts";
import { systemBin } from "../util/bin.ts";
import { nightLabel } from "../util/label.ts";
import { confinePath } from "../util/safe-path.ts";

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

/**
 * Pull the branch, then install what its lockfile now names. Without the
 * install, the checks would run on the version that was there before a merge.
 */
export function pullTarget(root: string, targetDir: string, run: (cmd: string, args: string[], cwd: string) => void = runQuietly): void {
  run(systemBin("git"), ["pull", "--ff-only"], root);
  const lock = join(targetDir, "package-lock.json");
  if (!existsSync(lock)) return;
  const wanted = createHash("sha256").update(readFileSync(lock)).digest("hex");
  const marker = join(targetDir, "node_modules", ".lucubra-lock");
  const installed = existsSync(marker) ? readFileSync(marker, "utf8") : null;
  if (installed === wanted) return;
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], targetDir);
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, wanted);
}

function runQuietly(cmd: string, args: string[], cwd: string): void {
  execFileSync(cmd, args, { cwd, stdio: "ignore", timeout: 10 * 60_000 });
}

function keyPath(given: string | undefined): string {
  return given ?? process.env["LUCUBRA_KEY"] ?? join(homedir(), ".lucubra", "lucubra.key");
}

/**
 * Delivery is best effort: a Telegram outage must not change the night's exit
 * code. The run log gets a delivery event, then a terminal night.end so the
 * shift parser does not mistake the delivery event for a still-running night.
 */
async function deliverNight(root: string, date: string, cycles: number): Promise<void> {
  let event = "deliver.sent";
  let data: Record<string, unknown> = {};
  const secrets: string[] = [];
  try {
    const credentials = readTelegramCredentials();
    if (credentials) {
      secrets.push(credentials.token, credentials.elevenLabsKey ?? "");
    }
    const result = await deliverReport(root, date, credentials ? { credentials } : {});
    data = {
      status: result.status,
      messageId: result.messageId,
      ...(result.voiceMessageId ? { voiceMessageId: result.voiceMessageId } : {}),
      ...(result.voiceError ? { voiceError: result.voiceError } : {}),
    };
  } catch (e) {
    event = "deliver.failed";
    const message = redactErrorText(e, secrets);
    data = { error: message };
    console.log(`telegram delivery failed: ${message}`);
  }
  try {
    const log = new RunLog(root, date, () => new Date());
    log.write(event, data);
    log.write("night.end", { cycles, delivery: event });
  } catch (e) {
    console.log(`telegram delivery log failed: ${redactErrorText(e)}`);
  }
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
      telegram: { type: "string", default: "auto" },
      offline: { type: "boolean", default: false },
      pull: { type: "boolean", default: false },
      "pause-in": { type: "string" },
      "jelly-bin": { type: "string" },
      fix: { type: "string", default: "local" },
    },
    strict: true,
  });
  let root: string;
  let configPath: string;
  let kp: string;
  let osvJson: string | undefined;
  let jellyBin: string | undefined;
  try {
    root = confinePath(values.root!, "--root");
    configPath = confinePath(join(root, values.config!), "--config");
    kp = values.key !== undefined ? keyPath(confinePath(values.key, "--key")) : keyPath(undefined);
    const osvArg = values["osv-json"];
    osvJson = osvArg ? confinePath(osvArg, "--osv-json") : process.env["LUCUBRA_OSV_JSON"] || undefined;
    jellyBin = values["jelly-bin"] ? confinePath(values["jelly-bin"]!, "--jelly-bin") : process.env["LUCUBRA_JELLY"];
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  let date = nightDate();
  if (values.date !== undefined) {
    try {
      date = nightLabel(values.date);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return 2;
    }
  }
  const config = loadConfig(configPath);
  if (values["budget-usd"]) config.budgetUsd = Number(values["budget-usd"]);
  if (!existsSync(kp)) {
    console.error(`no signing key at ${kp}; make one with docs/SETUP.md section 8 or pass --key`);
    return 2;
  }
  const privateKey = loadPrivateKey(readFileSync(kp, "utf8"));
  const tirion = values.tirion as NightDeps["tirion"];
  if (!["off", "auto", "on"].includes(tirion)) { console.error("--tirion is off, auto or on"); return 2; }
  const telegram = values.telegram as "off" | "auto" | "on";
  if (!["off", "auto", "on"].includes(telegram)) { console.error("--telegram is off, auto or on"); return 2; }
  const cacheDir = join(root, ".cache");
  const targetDir = join(root, config.target.dir);
  const sonarToken = process.env["SONARQUBE_TOKEN"]?.trim();
  const fix = values.fix as "off" | "local" | "pr";
  if (!["off", "local", "pr"].includes(fix)) { console.error("--fix is off, local or pr"); return 2; }
  const gh = /github\.com\/([^/]+)\/([^/#?]+)/.exec(config.repoUrl);
  if (config.target.outside && (fix !== "off" || values.pull)) { console.error("an outside project is read only: use --fix off and no --pull"); return 2; }
  const deps: NightDeps = {
    root,
    config,
    privateKey,
    publicKey: createPublicKey(privateKey),
    now: () => new Date(),
    scout: osvJson ? scoutFromFile(osvJson) : async () => runOsvScanner(targetDir),
    kev: values.offline ? async () => new Map() : () => loadKev(cacheDir, date),
    epss: values.offline ? async () => new Map() : (cves) => loadEpssForCves(cves, cacheDir, date),
    tirion,
    tirionReady: () => tirionReady(),
    ...(jellyBin ? { bins: { jelly: jellyBin } } : {}),
    fix,
    ...(gh ? { github: { owner: gh[1]!, repo: gh[2]!.replace(/\.git$/, "") } } : {}),
    ...(osvJson ? {} : { scanBranch: async (dir: string) => runOsvScanner(dir).findings }),
    ...(values["pause-in"] ? { pauseInStep: values["pause-in"] } : {}),
    ...(sonarToken ? { sonarToken } : {}),
    offline: values.offline,
  };
  const res = await runNight(deps, {
    date,
    hours: Number(values.hours),
    intervalMin: Number(values["interval-min"]),
    ...(values.pull ? { pull: () => pullTarget(root, targetDir) } : {}),
  });
  const last = res.cycles.at(-1);
  if (!last?.summary) {
    console.error(`night ${res.runId}: last cycle did not finish; see runs/${date}.jsonl`);
    return 1;
  }
  const s = last.summary;
  const n = (d: string) => s.findings.filter((f) => f.decision === d).length;
  console.log(`night ${date}: ${res.cycles.length} cycle(s); ${n("not_affected")} not affected, ${n("affected")} affected, ${n("under_investigation")} under investigation; log ${s.verify.ok ? "verifies" : "FAILS"} at ${s.treeHead?.size ?? 0} leaves; report/${date}.md`);
  if (!values.offline && telegram !== "off") {
    const shouldDeliver = telegram === "on" || existsSync(telegramCredentialsPath());
    if (shouldDeliver) await deliverNight(root, date, res.cycles.length);
  }
  return s.verify.ok ? 0 : 1;
}

/**
 * asof: rebuild the bitemporal belief index from the signed log, then answer
 * what Lucubra believed about one advisory at a past instant. Only the public
 * key is used; the signing key is never read.
 */
export async function asofCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string", default: "." },
      id: { type: "string" },
      at: { type: "string" },
      history: { type: "boolean", default: false },
    },
    strict: true,
  });
  let root: string;
  try {
    root = confinePath(values.root!, "--root");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const id = values.id;
  if (!id) {
    console.error("asof needs --id <advisory>");
    return 2;
  }
  if (!values.history && !values.at) {
    console.error("asof needs --at <ISO time>, or --history for every belief");
    return 2;
  }
  const pubFile = join(root, "keys", "lucubra.pub");
  if (!existsSync(pubFile)) {
    console.error(`no public key at ${pubFile}`);
    return 2;
  }
  let publicKey;
  try {
    publicKey = loadPublicKey(readFileSync(pubFile, "utf8"));
  } catch (e) {
    console.error(`cannot read ${pubFile}: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const memory = openBeliefs(join(root, ".omega", "beliefs.json"));
  try {
    await rebuildFromLog(memory, new EvidenceLog(root), publicKey);
    if (values.history) {
      const all = await beliefHistory(memory, id);
      if (all.length === 0) {
        console.log(`no beliefs for ${id}`);
        return 0;
      }
      console.log(JSON.stringify(all, null, 2));
      return 0;
    }
    const at = values.at!;
    if (Number.isNaN(Date.parse(at))) {
      console.error(`--at is not a valid ISO time: ${at}`);
      return 2;
    }
    const belief = await beliefAsOf(memory, id, at);
    if (!belief) {
      console.log(`no belief for ${id} at ${at}`);
      return 0;
    }
    console.log(JSON.stringify(belief, null, 2));
    return 0;
  } catch (e) {
    console.error(`asof failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    memory.close();
  }
}

/**
 * serve: the signed SonarQube webhook listener. A SUCCESS analysis for the
 * configured project starts one night cycle under webhook-<UTC date>. Runs are
 * serialised: an analysis that arrives during a run is queued once.
 */
export async function serveCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string", default: "." },
      config: { type: "string", default: "lucubra.config.json" },
      key: { type: "string" },
      port: { type: "string", default: "8787" },
      "osv-json": { type: "string" },
      offline: { type: "boolean", default: false },
      tirion: { type: "string", default: "auto" },
      fix: { type: "string", default: "local" },
    },
    strict: true,
  });
  let root: string;
  let configPath: string;
  let kp: string;
  let osvJson: string | undefined;
  try {
    root = confinePath(values.root!, "--root");
    configPath = confinePath(join(root, values.config!), "--config");
    kp = values.key !== undefined ? keyPath(confinePath(values.key, "--key")) : keyPath(undefined);
    const osvArg = values["osv-json"];
    osvJson = osvArg ? confinePath(osvArg, "--osv-json") : undefined;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const secret = process.env["LUCUBRA_WEBHOOK_SECRET"];
  if (!secret) {
    console.error("LUCUBRA_WEBHOOK_SECRET is not set; refusing to start the webhook listener");
    return 2;
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error("--port must be an integer from 0 to 65535");
    return 2;
  }
  const tirion = values.tirion as NightDeps["tirion"];
  if (!["off", "auto", "on"].includes(tirion)) { console.error("--tirion is off, auto or on"); return 2; }
  const fix = values.fix as "off" | "local" | "pr";
  if (!["off", "local", "pr"].includes(fix)) { console.error("--fix is off, local or pr"); return 2; }
  let config: NightConfig;
  try {
    config = loadConfig(configPath);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  if (!existsSync(kp)) {
    console.error(`no signing key at ${kp}; make one with docs/SETUP.md section 8 or pass --key`);
    return 2;
  }
  const privateKey = loadPrivateKey(readFileSync(kp, "utf8"));
  const publicKey = createPublicKey(privateKey);
  const targetDir = join(root, config.target.dir);
  const projectKey = config.sonar?.projectKey;
  const gh = /github\.com\/([^/]+)\/([^/#?]+)/.exec(config.repoUrl);
  if (!projectKey) console.error("warning: no sonar.projectKey in the config, so no webhook analysis will start a night");

  const runWebhookNight = async (date: string): Promise<void> => {
    const feedDay = new Date().toISOString().slice(0, 10);
    const cacheDir = join(root, ".cache");
    const sonarToken = process.env["SONARQUBE_TOKEN"]?.trim();
    const deps: NightDeps = {
      root,
      config,
      privateKey,
      publicKey,
      now: () => new Date(),
      scout: osvJson ? scoutFromFile(osvJson) : async () => runOsvScanner(targetDir),
      kev: values.offline ? async () => new Map() : () => loadKev(cacheDir, feedDay),
      epss: values.offline ? async () => new Map() : (cves) => loadEpssForCves(cves, cacheDir, feedDay),
      tirion,
      tirionReady: () => tirionReady(),
      fix,
      ...(gh ? { github: { owner: gh[1]!, repo: gh[2]!.replace(/\.git$/, "") } } : {}),
      ...(osvJson ? {} : { scanBranch: async (dir: string) => runOsvScanner(dir).findings }),
      ...(sonarToken ? { sonarToken } : {}),
      offline: values.offline,
    };
    try {
      const res = await runNight(deps, { date, hours: 0, intervalMin: 30 });
      const last = res.cycles.at(-1);
      console.log(`webhook night ${date}: ${res.cycles.length} cycle(s), ${last?.summary ? `${last.summary.findings.length} finding(s)` : "no summary"}`);
    } catch (e) {
      console.error(`webhook night ${date} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // One run at a time. An analysis that arrives during a run is queued once;
  // further arrivals during the same run do not add more work.
  const triggerNight = createSerialQueue(runWebhookNight);

  const server = createWebhookServer({
    secret,
    host: "127.0.0.1",
    port,
    onAnalysis: (analysis: SonarAnalysis) => {
      if (analysis.status !== "SUCCESS") return;
      if (!projectKey || analysis.projectKey !== projectKey) return;
      void triggerNight(`webhook-${new Date().toISOString().slice(0, 10)}`);
    },
  });
  try {
    if (!server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", reject);
      });
    }
  } catch (e) {
    console.error(`webhook server failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  console.log(`lucubra webhook listening on http://127.0.0.1:${bound}/webhooks/sonarqube`);
  return 0;
}

/** Rebuild report/<date>.md and .html from the night's journaled summary in the run log. */
export function reportCommand(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { root: { type: "string", default: "." }, date: { type: "string" } }, strict: true });
  let root: string;
  try {
    root = confinePath(values.root!, "--root");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  let date: string;
  try {
    date = nightLabel(values.date ?? nightDate());
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const file = join(root, "runs", `${date}.summary.json`);
  if (!existsSync(file)) {
    console.error(`no summary for ${date} at runs/${date}.summary.json; run lucubra night first`);
    return 1;
  }
  writeReport(root, JSON.parse(readFileSync(file, "utf8")) as NightSummary);
  console.log([join("report", `${date}.md`), join("report", `${date}.html`)].join("\n"));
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
  let root: string;
  let kp: string;
  let osvJson: string | undefined;
  try {
    root = confinePath(values.root!, "--root");
    kp = values.key !== undefined ? keyPath(confinePath(values.key, "--key")) : keyPath(undefined);
    const osvArg = values["osv-json"];
    osvJson = osvArg ? confinePath(osvArg, "--osv-json") : undefined;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const bin = resolve(join(import.meta.dirname, "..", "..", "bin", "lucubra.ts"));
  let date: string;
  try {
    date = nightLabel(values.date ?? nightDate());
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const step = DURABLE_STEP_IDS.find((id) => id === values.step);
  if (!step) {
    console.error(`--step must be one of: ${DURABLE_STEP_IDS.join(", ")}`);
    return 2;
  }
  // The child starts in the checked root; paths this process already checked go through its environment.
  const childEnv = { ...process.env, LUCUBRA_KEY: resolve(kp), ...(osvJson ? { LUCUBRA_OSV_JSON: osvJson } : {}) };
  const common = [
    "night",
    `--date=${date}`,
    "--tirion", "off",
    "--fix", "off",
    ...(values.offline ? ["--offline"] : []),
  ];
  const before = existsSync(join(root, "evidence")) ? leafCount(root) : 0;
  const headsBefore = existsSync(join(root, "evidence")) ? new EvidenceLog(root).treeHeads() : [];

  console.log(`plug-test: starting a night and killing it inside the ${step} step`);
  const killed = await new Promise<{ pid: number; code: number | null; signal: NodeJS.Signals | null }>((done) => {
    const child = spawn(process.execPath, [bin, ...common, `--pause-in=${step}`], { cwd: root, env: childEnv, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => {
      err += d;
      if (err.includes(`pausing inside step ${step}`)) child.kill("SIGKILL");
    });
    child.on("exit", (code, signal) => done({ pid: child.pid ?? -1, code, signal }));
  });
  if (killed.signal !== "SIGKILL") {
    console.log(`FAIL: the night ended on its own (exit ${killed.code}) before reaching ${step}`);
    return 1;
  }
  const midLeaves = leafCount(root);
  console.log(`plug-test: killed pid ${killed.pid} with SIGKILL; ${midLeaves - before} leaf/leaves were written before the kill`);

  const restart = await new Promise<number | null>((done) => {
    const child = spawn(process.execPath, [bin, ...common], { cwd: root, env: childEnv, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code) => done(code));
  });
  const log = new EvidenceLog(root);
  const leaves = log.leaves();
  const hashes = new Set(leaves.map((l) => Buffer.from(l.leafHash).toString("hex")));
  const failures: string[] = [];
  if (restart !== 0) failures.push(`the restarted night exited ${restart}`);
  if (hashes.size !== leaves.length) failures.push(`${leaves.length - hashes.size} duplicate leaf/leaves`);
  if (leaves.length !== midLeaves) failures.push(`the restart wrote ${leaves.length - midLeaves} more leaf/leaves for the same answers`);
  const pub = loadPublicKeyFromRoot(root, kp);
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
