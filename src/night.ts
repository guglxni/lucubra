/**
 * lucubra night (PLAN T-035): the overnight desk on Omega's durable task
 * journal. One night is one Omega durable run record; each cycle runs two
 * epochs through runOmegaDurableTaskEpoch, so a killed process resumes where it
 * stopped and a finished step is never redone:
 *
 *   plan   (per cycle)            scout -> enrich -> triage
 *   assess (per night+commit+findings)  tracer -> probe -> refute -> debate -> record -> fix -> learn -> publish
 *
 * The debate keeps the step id "tirion-refute", so older journals and reports still read.
 *
 * The assess epoch id is the night, the commit and a digest of the findings, so
 * a cycle that sees nothing new replays in milliseconds and appends nothing,
 * while each new night proves everything again. The leaf
 * append is idempotent by leaf hash, so even a step killed after its side
 * effect cannot write a duplicate leaf.
 */
import { createHash, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SqliteDurableRunStore,
  SqliteOmegaDurableTaskJournalStore,
  runOmegaDurableTaskEpoch,
  type OmegaDurableTaskEpochReceipt,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import { Finding, OracleVerdict, fixBranch, parseHandOff, type VexJustification } from "./contracts.ts";
import { signStatement, buildStatement, statementId, Statement, type AssessmentPredicate } from "./audit/statement.ts";
import { EvidenceLog } from "./audit/log.ts";
import { verifyEnvelope } from "./audit/dsse.ts";
import { verifyLog } from "./audit/verify.ts";
import { parseOsvScannerJson, type ScoutFinding } from "./scout/osv.ts";
import { symbolsFor } from "./scout/symbols.ts";
import type { KevEntry } from "./scout/kev.ts";
import type { EpssScore } from "./scout/epss.ts";
import { rankFindings, selectWithinBudget, DEFAULT_COST_USD, type AssessPath } from "./triage/rank.ts";
import { fastPath } from "./triage/fastpath.ts";
import { runJelly, jellyVerdict } from "./oracle/jelly.ts";
import { runProbes, probeVerdict } from "./probe/run.ts";
import { refuterVerdict } from "./oracle/refuter.ts";
import { runHttpProbes, type HttpProbeConfig } from "./probe/http.ts";
import { sonarTaintVerdict } from "./oracle/sonar-taint.ts";
import { debateClaim, safeDebateFilePart, type DebateOutcome, type DebateSide } from "./crew/debate.ts";
import { dream, lessonsFor, lessonsFromNight, openLessons, recordLessons, type LessonRole } from "./memory/lessons.ts";
import { listInbox, MERGE_TOOL, openInbox, parseMergeArguments, queueMerge } from "./approve/inbox.ts";
import { planFixed } from "./vex/fixed.ts";
import { tirionFix, type TirionFix } from "./tirion/fixer.ts";
import { promote } from "./vex/promote.ts";
import { buildVexDocument, buildVexStatement, serializeVex, type VexStatement } from "./vex/openvex.ts";
import { vexctlRoundTrip, grypeWithVex, type ToolCheck, type GrypeSummary } from "./vex/tools.ts";
import { BudgetLedger, type LedgerState } from "./budget.ts";
import { writeReport } from "./report/morning.ts";
import { upgradeFix, type UpgradeResult } from "./fixer/upgrade.ts";
import { openBeliefs, rebuildFromLog } from "./memory/beliefs.ts";
import type { Exec } from "./util/exec.ts";
import { nightLabel } from "./util/label.ts";
import { byCodeUnit } from "./util/order.ts";
import { systemBin } from "./util/bin.ts";
import { fetchOpenIssues, type SonarFetch } from "./scout/sonar.ts";
import { gateRungForBranch } from "./verify/gate.ts";

export interface NightConfig {
  repoUrl: string;
  /** purl prefix for the OpenVEX product; the commit is appended. */
  product: string;
  author: string;
  target: {
    dir: string;
    entry: string;
    scanDirs: string[];
    /** The route probe: a module that exports its handlers. */
    routesModule?: string;
    routesExport?: string;
    /** The server probe, for a project that has no such module. */
    http?: HttpProbeConfig;
    /** The target is a checkout of someone else's repository: use its commit, and never write to it. */
    outside?: boolean;
    /** The ref the statements name. Defaults to refs/heads/main. */
    ref?: string;
  };
  /** Where the VEX file is published. Defaults to its place in repoUrl. */
  vexUrl?: string;
  vexFile: string;
  budgetUsd: number;
  /** Optional SonarQube taint oracle; without it the sonar-taint step records nothing. */
  sonar?: { projectKey: string; branch?: string };
}

export interface NightDeps {
  /** Folder that holds evidence/, vex/, runs/, report/ and .omega/. */
  root: string;
  config: NightConfig;
  privateKey: KeyObject;
  publicKey: KeyObject;
  now: () => Date;
  scout: () => Promise<{ findings: ScoutFinding[]; skipped: string[] }>;
  kev: () => Promise<Map<string, KevEntry>>;
  epss: (cves: string[]) => Promise<Map<string, EpssScore>>;
  /** Whether a signed-in Tirion should add the model refuter. */
  tirion: "off" | "auto" | "on";
  tirionReady?: () => Promise<{ ready: boolean; detail: string }>;
  exec?: Exec;
  bins?: { jelly?: string; vitest?: string; vexctl?: string; grype?: string; tirion?: string; git?: string; gh?: string };
  /** What to do with affected findings that have a published fix: nothing, a local branch through the ladder, or also a pull request. */
  fix?: "off" | "local" | "pr";
  /** Rescan a worktree's target app (OSV-Scanner) for the upgrade repro rung. */
  scanBranch?: (targetDir: string) => Promise<ScoutFinding[]>;
  /** GitHub owner and repo for fix pull requests. */
  github?: { owner: string; repo: string };
  /** Test hook for plug-test: hang inside this step, after its side effects, until killed. */
  pauseInStep?: string;
  commit?: () => string;
  /** SonarQube token, read from SONARQUBE_TOKEN by the CLI. Never logged. Optional for public projects. */
  sonarToken?: string;
  /** Injected SonarQube Web API fetch shared by the gate and issue calls. */
  sonarFetch?: SonarFetch;
  /** Injected sleep for the fix step's gate polling. */
  sleep?: (ms: number) => Promise<void>;
  /** Optional override for the Tirion fixer, for tests. */
  tirionFix?: TirionFix;
  /** Offline runs must not call the SonarQube Web API. */
  offline?: boolean;
}

export interface CycleResult {
  nightId: string;
  cycle: number;
  baseSha: string;
  plan: OmegaDurableTaskEpochReceipt;
  assess: OmegaDurableTaskEpochReceipt | null;
  summary: NightSummary | null;
}

export type { DebateSide } from "./crew/debate.ts";

/** One debate as the tirion-refute step journals it. */
interface DebateRow extends Omit<DebateOutcome, "verdict"> {
  /** findingKey of the advisory. */
  findingId: string;
  package: string;
}

export interface LessonsSummary {
  learned: string[];
  refreshed: number;
  live: number;
  expired: number;
  dreamId: string | null;
  note: string | null;
}

export interface MergeRequestRow {
  id: string;
  pullRequest: number;
  headSha: string;
  findingId: string;
  package: string;
  version: string;
}

export interface FindingRow {
  id: string;
  aliases: string[];
  package: string;
  version: string;
  path: AssessPath;
  decision: string;
  justification?: VexJustification;
  reason: string;
  oracles: { oracle: string; kind: string; verdict: string; detail: string; evidenceRef: string }[];
  leaf: number | null;
  statementId: string;
  rank: number;
  reasons: string[];
  debate?: {
    outcome: "upheld" | "refuted" | "contested" | "incomplete";
    transcript: string;
    rounds: number;
    challenger: DebateSide | null;
    defender: DebateSide | null;
  };
}

export interface SonarTaintSummary {
  /** False when the step was not configured or the run is offline; then verdicts is empty. */
  ran: boolean;
  detail: string;
  verdicts: { findingId: string; verdict: OracleVerdict }[];
}

export interface SonarGateSummary {
  /** False when the step was not configured, offline, or both API calls failed. */
  ran: boolean;
  /** Raw quality gate status, or "unknown" when the gate did not answer. */
  status: string;
  detail: string;
  /** Open issue count per SonarQube severity. */
  openIssues: Record<string, number>;
}

export interface BeliefIndexSummary {
  /** Path relative to the night root. */
  path: string;
  ok: boolean;
  detail: string;
}

export interface NightSummary {
  date: string;
  baseSha: string;
  generatedAt: string;
  findings: FindingRow[];
  skipped: string[];
  treeHead: { size: number; rootHash: string; timestamp: string } | null;
  verify: { ok: boolean; failures: string[]; warnings: string[] };
  vexFile: string;
  vexctl: ToolCheck;
  grype: GrypeSummary;
  budget: { capUsd: number; spentUsd: number };
  tirion: string;
  fixes: UpgradeResult[];
  sonarTaint: SonarTaintSummary;
  /** Absent in summaries written before the sonar-gate step existed. */
  sonarGate?: SonarGateSummary;
  beliefs: BeliefIndexSummary;
  lessons?: LessonsSummary;
  fixed?: { id: string; package: string; from: string; to: string | null; reason: string }[];
  mergeRequests?: MergeRequestRow[];
}

const PLAN_TASK = "lucubra-plan";
/** Same commit and answer, but evidence older than this: record a re-proof so promoted claims stay inside the 24 h freshness window. */
const REPROOF_AFTER_MS = 20 * 3600_000;
const ASSESS_TASK = "lucubra-assess";

/** Every durable step id, in the order the plan and assess epochs define them. */
export const DURABLE_STEP_IDS = [
  "scout",
  "enrich",
  "triage",
  "tracer",
  "probe",
  "refute",
  "sonar-taint",
  "sonar-gate",
  "tirion-refute",
  "record",
  "fix",
  "learn",
  "publish",
] as const;

/** Append-only JSON-lines run log: runs/<date>.jsonl. */
export class RunLog {
  readonly file: string;
  private readonly now: () => Date;
  constructor(root: string, date: string, now: () => Date) {
    this.now = now;
    this.file = join(root, "runs", `${nightLabel(date)}.jsonl`);
    mkdirSync(dirname(this.file), { recursive: true });
  }
  write(event: string, data: Record<string, unknown> = {}): void {
    appendFileSync(this.file, JSON.stringify({ ts: this.now().toISOString(), event, ...data }) + "\n");
  }
}

function digest(v: unknown): string {
  return createHash("sha256").update(JSON.stringify(v)).digest("hex");
}

/** Two agents, two rounds. */
const DEBATE_CALLS = 4;

/** Saved debate answers belong to one night: a restart reuses them, the next night asks again. */
function debateKey(date: string, baseSha: string, f: Finding): string {
  return safeDebateFilePart(`${date}-${baseSha.slice(0, 7)}-${f.id}-${f.package?.name ?? "unknown"}-${f.package?.version ?? "unknown"}`);
}

function gitHead(root: string, bin?: string): string {
  return execFileSync(bin ?? systemBin("git"), ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

function pidAlive(pid: unknown): boolean {
  if (typeof pid !== "number") return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/**
 * A failed step is final for its epoch in Omega's journal, so a retry runs as a
 * new attempt: <epoch>:a<n>, where n moves up after an attempt that failed.
 */
async function currentAttempt(journal: SqliteOmegaDurableTaskJournalStore, taskId: string, base: string): Promise<string> {
  const records = (await journal.list({ taskId })).filter((r) => r.epochId === base || r.epochId.startsWith(`${base}:a`));
  let attempt = 0;
  for (const r of records) {
    const m = /:a(\d+)$/.exec(r.epochId);
    attempt = Math.max(attempt, m ? Number(m[1]) : 0);
  }
  const failed = records.some((r) => r.epochId === `${base}:a${attempt}` && r.status === "failed");
  return `${base}:a${failed ? attempt + 1 : attempt}`;
}

/** Steps an earlier, now dead, process started but never finished: safe to take over. */
async function orphanedSteps(journal: SqliteOmegaDurableTaskJournalStore, taskId: string, epochId: string): Promise<string[]> {
  const started = await journal.list({ taskId, epochId, status: "started" });
  return started.filter((r) => !pidAlive((r.metadata as Record<string, unknown> | undefined)?.["pid"])).map((r) => r.stepId);
}

function pauseIfAsked(deps: NightDeps, step: string): Promise<void> {
  if (deps.pauseInStep !== step) return Promise.resolve();
  process.stderr.write(`lucubra: pausing inside step ${step} (pid ${process.pid})\n`);
  return new Promise(() => { /* hang until killed */ });
}

/** Tirion's own cost for a run, or our higher estimate when it reports none. */
function recordTirion(ledger: BudgetLedger, step: string, usd: number | null): void {
  if (usd === null) ledger.record(step, DEFAULT_COST_USD.assess, "estimate; Tirion did not report a cost");
  else ledger.record(step, usd, "reported by Tirion");
}

/**
 * One SonarQube query for one finding. The oracle turns an API error into
 * "unknown"; this wrapper is the last line of defence so a SonarQube outage can
 * never fail the durable night.
 */
async function sonarTaintFor(deps: NightDeps, cfg: NightConfig, targetDir: string, baseSha: string, finding: Finding): Promise<OracleVerdict> {
  const sonar = cfg.sonar!;
  try {
    return await sonarTaintVerdict(finding, {
      baseSha,
      now: deps.now(),
      targetDir,
      targetPath: cfg.target.dir,
      projectKey: sonar.projectKey,
      ...(sonar.branch ? { branch: sonar.branch } : {}),
      token: deps.sonarToken,
    });
  } catch (e) {
    const token = deps.sonarToken ?? "";
    const message = e instanceof Error ? e.message : String(e);
    const detail = token ? message.split(token).join("[redacted]") : message;
    return parseHandOff(
      OracleVerdict,
      {
        oracle: "sonar_taint",
        kind: "static_analysis",
        verdict: "unknown",
        evidenceRef: "sonar:error",
        detail: `SonarQube taint query failed: ${detail}`,
        observedAt: deps.now().toISOString(),
        baseSha,
      },
      "night.sonar-taint",
    );
  }
}

/**
 * Main-branch SonarQube gate and open issue counts. Both calls are best effort:
 * an API error is reported in the summary and never fails the night.
 */
export async function sonarGateFor(deps: NightDeps, cfg: NightConfig): Promise<SonarGateSummary> {
  const sonar = cfg.sonar;
  if (!sonar?.projectKey) {
    return { ran: false, status: "unknown", detail: "SonarQube gate is not configured: sonar.projectKey is missing", openIssues: {} };
  }
  if (deps.offline) {
    return { ran: false, status: "unknown", detail: "offline run: SonarQube gate was not queried", openIssues: {} };
  }
  const branch = sonar.branch ?? "main";
  const token = deps.sonarToken?.trim() || undefined;
  const fetchText = deps.sonarFetch;
  const redact = (text: string) => (token ? text.split(token).join("[redacted]") : text);

  let status = "unknown";
  let gateDetail = "";
  let gateOk = false;
  try {
    const r = await gateRungForBranch(sonar.projectKey, branch, token, fetchText);
    status = r.pass ? "OK" : (/^quality gate (WARN|ERROR|NONE)\b/.exec(r.detail)?.[1] ?? "ERROR");
    gateDetail = r.detail;
    gateOk = true;
  } catch (e) {
    gateDetail = `gate request failed: ${redact(e instanceof Error ? e.message : String(e))}`;
  }

  const openIssues: Record<string, number> = {};
  let issuesDetail = "";
  let issuesOk = false;
  try {
    const result = await fetchOpenIssues({
      projectKey: sonar.projectKey,
      branch,
      ...(token ? { token } : {}),
      ...(fetchText ? { fetchText } : {}),
    });
    for (const issue of result.issues) {
      const severity = issue.severity ?? "UNKNOWN";
      openIssues[severity] = (openIssues[severity] ?? 0) + 1;
    }
    issuesDetail = `${result.issues.length} open issue(s)`;
    issuesOk = true;
  } catch (e) {
    issuesDetail = `open issues request failed: ${redact(e instanceof Error ? e.message : String(e))}`;
  }

  return {
    ran: gateOk || issuesOk,
    status: gateOk ? status : "unknown",
    detail: `branch ${branch}: ${gateDetail || "gate unavailable"}; ${issuesDetail}`,
    openIssues,
  };
}

/**
 * Rebuild .omega/beliefs.json from the signed log. The log is authoritative, so
 * a failure here is reported in the summary and never fails the night.
 */
async function rebuildBeliefIndex(deps: NightDeps, log: EvidenceLog): Promise<BeliefIndexSummary> {
  const path = join(".omega", "beliefs.json");
  try {
    const memory = openBeliefs(join(deps.root, path));
    try {
      await rebuildFromLog(memory, log, [deps.publicKey]);
      const count = (await memory.store.list("global")).length;
      return { path, ok: true, detail: `rebuilt ${path} from the signed log (${count} belief${count === 1 ? "" : "s"})` };
    } finally {
      memory.close();
    }
  } catch (e) {
    return { path, ok: false, detail: `belief index rebuild failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Latest assessment in the log, with its leaf index, per finding id and also per finding key (id and package version). */
export function latestStatements(log: EvidenceLog, trusted: readonly KeyObject[]): Map<string, { statement: Statement; leaf: number }> {
  const out = new Map<string, { statement: Statement; leaf: number }>();
  for (const leaf of log.leaves()) {
    const r = verifyEnvelope(leaf.envelope, trusted);
    if (!r.ok) continue;
    const parsed = Statement.safeParse(JSON.parse(r.payload.toString("utf8")));
    if (!parsed.success || parsed.data.predicate.kind !== "assessment") continue;
    const { finding } = parsed.data.predicate;
    const latest = { statement: parsed.data, leaf: leaf.index };
    out.set(finding.id, latest);
    out.set(findingKey(finding), latest);
  }
  return out;
}

/** Lessons are advice. A broken store costs the advice, never the night. */
async function adviceFor(root: string, role: LessonRole, pkg: string | undefined, now: Date): Promise<string[]> {
  try {
    return await lessonsFor(openLessons(root, now).store, { role, ...(pkg ? { package: pkg } : {}) }, now);
  } catch {
    return [];
  }
}

/** Learn from this night, then let Omega drop what expired. No lesson changes a decision. */
async function learnFrom(root: string, debates: readonly DebateRow[], fixes: readonly { result: UpgradeResult; package: string; targetVersion: string }[], now: Date): Promise<LessonsSummary> {
  const out: LessonsSummary = { learned: [], refreshed: 0, live: 0, expired: 0, dreamId: null, note: null };
  try {
    const opened = openLessons(root, now);
    out.note = opened.note ? "the lessons file was damaged; it was set aside and a new one started" : null;
    const lessons = lessonsFromNight({
      debates: debates.map((d) => ({ findingId: d.findingId.split("|")[0]!, package: d.package, outcome: d.outcome })),
      fixes: fixes.map((f) => ({ findingId: f.result.findingId, package: f.package, targetVersion: f.targetVersion, passed: f.result.passed, stoppedAt: f.result.stoppedAt, detail: `${f.result.ladder.map((r) => r.detail).join("; ")}; ${f.result.detail}` })),
    });
    const known = new Set((await opened.store.list("agent")).map((r) => r.content));
    await recordLessons(opened.store, lessons, now);
    const texts = [...new Set(lessons.map((l) => l.text))];
    out.learned = texts.filter((t) => !known.has(t));
    out.refreshed = texts.length - out.learned.length;
    const slept = await dream(root, opened.store, now);
    out.expired = slept.expired;
    out.dreamId = slept.dreamId;
    out.live = (await opened.store.list("agent")).length - out.learned.length;
  } catch {
    // The full error can name local paths, and this text is published.
    out.note = "the lessons step did not finish; no decision depends on it";
  }
  return out;
}

/** Merges that wait for a person right now. Read on every cycle, so a decided one leaves the report. */
async function pendingMerges(root: string, now: Date): Promise<MergeRequestRow[]> {
  if (!existsSync(join(root, ".omega", "approvals.json"))) return [];
  const rows: MergeRequestRow[] = [];
  for (const request of await listInbox(openInbox(root), now)) {
    if (request.status !== "pending" || request.toolName !== MERGE_TOOL) continue;
    const a = parseMergeArguments(request.arguments);
    if (a) rows.push({ id: request.id, pullRequest: a.pullRequest, headSha: a.headSha, findingId: a.findingId, package: a.package, version: a.version });
  }
  return rows;
}

function readLock(targetDir: string): unknown {
  try { return JSON.parse(readFileSync(join(targetDir, "package-lock.json"), "utf8")); } catch { return null; }
}

function lockedVersion(lock: unknown, name: string): string | null {
  const entry = (lock as { packages?: Record<string, { version?: unknown }> } | null)?.packages?.[`node_modules/${name}`];
  return typeof entry?.version === "string" ? entry.version : null;
}

function sideSays(role: string, side: DebateSide | null): string {
  if (!side) return `${role} gave no usable answer`;
  const last = side.last === "holds" ? "the claim holds" : side.last === "broken" ? "the claim is broken" : "nothing usable in the last round";
  return `${role} says ${last}: ${side.reason}`;
}

/** Why a contested claim goes to a person, with both arguments. */
function contestedReason(d: DebateRow): string {
  return `the two agents did not settle it in ${d.rounds} round(s). ${sideSays("Challenger", d.challenger)}. ${sideSays("Defender", d.defender)}. A person must decide; the debate is in ${d.transcriptPath}.`;
}

const TRIAGE = (x: unknown) => x as {
  items: { finding: Finding; path: AssessPath; rank: number; reasons: string[]; fastpath: { justification: "component_not_present"; verdict: OracleVerdict } | null }[];
  dropped: string[];
};

export async function runCycle(deps: NightDeps, opts: { date: string; cycle: number; log: RunLog }): Promise<CycleResult> {
  nightLabel(opts.date);
  const root = deps.root;
  const cfg = deps.config;
  const targetDir = join(root, cfg.target.dir);
  const baseSha = (deps.commit ?? (() => gitHead(cfg.target.outside ? targetDir : root, deps.bins?.git)))();
  const sha7 = baseSha.slice(0, 7);
  // A run on another project keeps its results in its own folder, which has no templates of its own.
  const ownPrompts = join(root, "prompts", "challenger.md");
  const promptsDir = existsSync(ownPrompts) ? dirname(ownPrompts) : join(dirname(fileURLToPath(import.meta.url)), "..", "prompts");
  const nightId = `night:${opts.date}`;
  const statement = (predicate: Parameters<typeof buildStatement>[2]) => buildStatement(cfg.repoUrl, baseSha, predicate, cfg.target.ref);
  mkdirSync(join(root, ".omega"), { recursive: true });
  const journal = await SqliteOmegaDurableTaskJournalStore.open(join(root, ".omega", "journal.sqlite"));
  try {
    const meta = { pid: process.pid };
    const planEpoch = await currentAttempt(journal, PLAN_TASK, `${opts.date}:${sha7}:c${opts.cycle}`);
    const plan = await runOmegaDurableTaskEpoch({
      taskId: PLAN_TASK,
      epochId: planEpoch,
      journal,
      takeOverStepIds: await orphanedSteps(journal, PLAN_TASK, planEpoch),
      steps: [
        { stepId: "scout", stepKind: "activity", metadata: meta, handler: async () => ({ result: JSON.parse(JSON.stringify(await deps.scout())) }) },
        {
          stepId: "enrich", stepKind: "activity", metadata: meta,
          handler: async (ctx) => {
            const scout = ctx.priorResults["scout"] as unknown as { findings: ScoutFinding[] };
            const cves = [...new Set(scout.findings.flatMap((s) => [s.finding.id, ...s.finding.aliases]).filter((x) => /^CVE-/.test(x)))].sort(byCodeUnit);
            const notes: string[] = [];
            let kev: [string, KevEntry][] = [];
            let epss: [string, EpssScore][] = [];
            try { kev = [...(await deps.kev()).entries()].filter(([c]) => cves.includes(c)); } catch (e) { notes.push(`KEV unavailable: ${(e as Error).message}`); }
            try { epss = [...(await deps.epss(cves)).entries()]; } catch (e) { notes.push(`EPSS unavailable: ${(e as Error).message}`); }
            return { result: JSON.parse(JSON.stringify({ kev, epss, notes })) };
          },
        },
        {
          stepId: "triage", stepKind: "activity", metadata: meta,
          handler: async (ctx) => {
            const raw = ctx.priorResults["scout"] as unknown as { findings: ScoutFinding[]; skipped: string[] };
            // One finding per advisory and package version, even when the scanner saw it in two lockfiles.
            const seen = new Set<string>();
            const scout = { skipped: raw.skipped, findings: raw.findings.filter((s) => { const k = `${s.finding.id}|${s.finding.package?.name}@${s.finding.package?.version}`; if (seen.has(k)) return false; seen.add(k); return true; }) };
            const enrich = ctx.priorResults["enrich"] as unknown as { kev: [string, KevEntry][]; epss: [string, EpssScore][] };
            const now = deps.now();
            // The deterministic oracles cost nothing, so every finding is assessed; the budget
            // caps only the Tirion refuter, which the tirion-refute step charges to the ledger.
            const costs = { ...DEFAULT_COST_USD, assess: 0 };
            const fp = new Map(scout.findings.map((s) => [findingKey(s.finding), fastPath(s, { baseSha, now, root })]));
            const ranked = rankFindings(
              scout.findings.map((s) => ({ finding: Finding.parse(s.finding), path: fp.get(findingKey(s.finding)) ? "fastpath" as const : "assess" as const })),
              new Map(enrich.kev), new Map(enrich.epss), costs,
            );
            const chosen = selectWithinBudget(ranked, cfg.budgetUsd);
            const chosenIds = new Set(chosen.map((c) => c.finding.id));
            const items = chosen.map((c) => ({ finding: c.finding, path: c.path, rank: c.rank, reasons: c.reasons, fastpath: fp.get(findingKey(c.finding)) ?? null }));
            const dropped = [...scout.skipped, ...ranked.filter((r) => !chosenIds.has(r.finding.id)).map((r) => `${r.finding.id}: over tonight's budget`)];
            return { result: JSON.parse(JSON.stringify({ items, dropped })) };
          },
        },
      ],
    });
    opts.log.write("epoch", { task: PLAN_TASK, epoch: planEpoch, status: plan.status, steps: plan.steps.map((s) => ({ step: s.stepId, status: s.status, replayed: s.replayed, error: s.error })) });
    if (plan.status !== "succeeded") return { nightId, cycle: opts.cycle, baseSha, plan, assess: null, summary: null };

    const triage = TRIAGE(plan.steps.find((s) => s.stepId === "triage")!.result);
    const assessEpoch = await currentAttempt(journal, ASSESS_TASK, `${opts.date}:${sha7}:${digest(triage.items.map((i) => [i.finding.id, i.finding.package, i.path])).slice(0, 16)}`);
    const assessIds = triage.items.filter((i) => i.path !== "fastpath").map((i) => i.finding);
    const ctxNow = () => ({ baseSha, now: deps.now() });
    const log = new EvidenceLog(root).init();
    const tirionWanted = deps.tirion !== "off";

    const steps: OmegaDurableTaskStepDefinition[] = [
      {
        stepId: "tracer", stepKind: "activity", metadata: meta,
        handler: async () => {
          const run = await runJelly({ targetDir, entry: cfg.target.entry, findings: assessIds, workDir: join(targetDir, ".lucubra"), ...(deps.bins?.jelly ? { bin: deps.bins.jelly } : {}), ...(deps.exec ? { exec: deps.exec } : {}) });
          return { result: JSON.parse(JSON.stringify(assessIds.map((f) => jellyVerdict(f, run, { ...ctxNow(), root })))) };
        },
      },
      {
        stepId: "probe", stepKind: "activity", metadata: meta,
        handler: async () => {
          const { http, routesModule, routesExport } = cfg.target;
          if (!http && !(routesModule && routesExport)) throw new Error("the target needs routesModule and routesExport, or http");
          const outcomes = http
            ? await runHttpProbes({ dir: targetDir, scanDirs: cfg.target.scanDirs, http }, assessIds)
            : await runProbes({ dir: targetDir, routesModule: routesModule!, routesExport: routesExport! }, assessIds, { ...(deps.exec ? { exec: deps.exec } : {}), ...(deps.bins?.vitest ? { vitestBin: deps.bins.vitest } : {}) });
          return { result: JSON.parse(JSON.stringify(assessIds.map((f) => probeVerdict(f, outcomes.get(f.id), ctxNow())))) };
        },
      },
      {
        stepId: "refute", stepKind: "activity", metadata: meta,
        handler: () => ({ result: JSON.parse(JSON.stringify(assessIds.map((f) => refuterVerdict(f, targetDir, cfg.target.scanDirs, ctxNow())))) }),
      },
      {
        stepId: "sonar-taint", stepKind: "activity", metadata: meta,
        handler: async () => {
          const sonar = cfg.sonar;
          if (!sonar?.projectKey) {
            const result: SonarTaintSummary = { ran: false, detail: "SonarQube taint is not configured: sonar.projectKey is missing", verdicts: [] };
            return { result };
          }
          if (deps.offline) {
            const result: SonarTaintSummary = { ran: false, detail: "offline run: SonarQube taint was not queried", verdicts: [] };
            return { result };
          }
          try {
            const verdicts: SonarTaintSummary["verdicts"] = [];
            for (const f of assessIds) verdicts.push({ findingId: f.id, verdict: await sonarTaintFor(deps, cfg, targetDir, baseSha, f) });
            const reachable = verdicts.filter((v) => v.verdict.verdict === "reachable").length;
            const result: SonarTaintSummary = {
              ran: true,
              detail: `queried SonarQube for ${assessIds.length} finding(s): ${reachable} reachable, ${verdicts.length - reachable} unknown`,
              verdicts,
            };
            return { result };
          } catch (e) {
            const result: SonarTaintSummary = {
              ran: false,
              detail: `SonarQube taint step failed: ${e instanceof Error ? e.message : String(e)}`,
              verdicts: [],
            };
            return { result };
          }
        },
      },
      {
        stepId: "sonar-gate", stepKind: "activity", metadata: meta,
        handler: async () => {
          try {
            return { result: await sonarGateFor(deps, cfg) };
          } catch (e) {
            const result: SonarGateSummary = {
              ran: false,
              status: "unknown",
              detail: `SonarQube gate step failed: ${e instanceof Error ? e.message : String(e)}`,
              openIssues: {},
            };
            return { result };
          }
        },
      },
      {
        stepId: "tirion-refute", stepKind: "activity", metadata: meta,
        handler: async (ctx) => {
          const ledger = new BudgetLedger({ capUsd: cfg.budgetUsd, entries: [] });
          if (!tirionWanted) return { result: { ran: false, ready: false, detail: "tirion refuter is off", verdicts: [], ledger: ledger.state() } as never };
          const ready = deps.tirionReady ? await deps.tirionReady() : { ready: false, detail: "no readiness check" };
          if (!ready.ready) return { result: { ran: false, ready: false, detail: `tirion not ready: ${ready.detail}`, verdicts: [], ledger: ledger.state() } as never };
          const verdicts: { findingId: string; verdict: OracleVerdict }[] = [];
          const debates: DebateRow[] = [];
          let unfunded = 0;
          for (const [i, f] of assessIds.entries()) {
            const forF = (["tracer", "probe", "refute"] as const).map((k) => (ctx.priorResults[k] as unknown as OracleVerdict[])[i]!);
            if (!forF.every((v) => v.verdict === "not_reachable")) continue; // only debate claims that could promote
            const key = findingKey(f);
            // A debate is up to four calls. Half a debate settles nothing, so it starts only when all four fit.
            const saved = existsSync(join(root, ".omega", "debates", debateKey(opts.date, baseSha, f)));
            if (!saved && !ledger.fits(DEFAULT_COST_USD.assess * DEBATE_CALLS)) { unfunded++; continue; }
            try {
              const d = await debateClaim({
                finding: f,
                claim: { status: "not_affected", justification: "vulnerable_code_not_in_execute_path", impactStatement: forF.map((v) => v.detail).join(" "), evidenceIds: forF.map((v) => v.evidenceRef) },
                repo: cfg.repoUrl, baseSha, targetDir, promptsDir, root, now: deps.now,
                key: debateKey(opts.date, baseSha, f),
                lessons: await adviceFor(root, "challenger", f.package?.name, deps.now()),
                spend: {
                  mayRun: () => ledger.fits(DEFAULT_COST_USD.assess),
                  record: (step, usd) => recordTirion(ledger, step, usd),
                  replayed: (step, usd) => ledger.record(step, usd ?? DEFAULT_COST_USD.assess, "paid before a restart"),
                },
                ...(deps.exec ? { exec: deps.exec } : {}),
              });
              const { verdict, ...rest } = d;
              verdicts.push({ findingId: key, verdict });
              debates.push({ findingId: key, package: f.package?.name ?? "", ...rest });
              opts.log.write("debate", { finding: f.id, package: f.package?.name ?? null, outcome: d.outcome, rounds: d.rounds, calls: d.calls, usd: d.usd });
            } catch (e) {
              // The three deterministic checks still stand; the statement says the debate gave no answer.
              opts.log.write("debate.failed", { finding: f.id, error: e instanceof Error ? e.message : String(e) });
              verdicts.push({ findingId: key, verdict: parseHandOff(OracleVerdict, { oracle: "tirion_refuter", kind: "model_judge", verdict: "unknown", evidenceRef: "tirion:error", detail: "the debate could not be completed; see debate.failed in the run log", observedAt: deps.now().toISOString(), baseSha }, "night.debate") });
            }
          }
          const detail = `${ready.detail}; ${debates.length} claim(s) debated${unfunded ? `; ${unfunded} not debated, over tonight's budget` : ""}`;
          return { result: JSON.parse(JSON.stringify({ ran: true, ready: true, detail, verdicts, debates, ledger: ledger.state() })) };
        },
      },
      {
        stepId: "record", stepKind: "activity", metadata: meta,
        handler: async (ctx) => {
          const now = deps.now();
          const byFinding = new Map<string, OracleVerdict[]>();
          for (const k of ["tracer", "probe", "refute"] as const) {
            (ctx.priorResults[k] as unknown as OracleVerdict[]).forEach((v, i) => {
              const id = findingKey(assessIds[i]!);
              byFinding.set(id, [...(byFinding.get(id) ?? []), v]);
            });
          }
          for (const t of (ctx.priorResults["tirion-refute"] as unknown as { verdicts: { findingId: string; verdict: OracleVerdict }[] }).verdicts) {
            byFinding.set(t.findingId, [...(byFinding.get(t.findingId) ?? []), t.verdict]);
          }
          const debates = new Map(((ctx.priorResults["tirion-refute"] as unknown as { debates?: DebateRow[] }).debates ?? []).map((d) => [d.findingId, d]));
          const sonar = (ctx.priorResults["sonar-taint"] as unknown as SonarTaintSummary | undefined)?.verdicts ?? [];
          const sonarPromotion = new Map<string, OracleVerdict[]>();
          const sonarRecorded = new Map<string, OracleVerdict[]>();
          for (const t of sonar) {
            const target = t.verdict.verdict === "reachable" ? sonarPromotion : sonarRecorded;
            target.set(t.findingId, [...(target.get(t.findingId) ?? []), t.verdict]);
          }
          const latest = latestStatements(log, [deps.publicKey]);
          const rows: FindingRow[] = [];
          const times = new Map<string, number>();
          for (const { finding } of triage.items) times.set(finding.id, (times.get(finding.id) ?? 0) + 1);
          for (const item of triage.items) {
            const f = item.finding;
            // One advisory can hit several packages or versions. Each needs its own statement and its own history.
            const shared = times.get(f.id)! > 1;
            const sid = statementId(shared && f.package ? `${f.id}/${f.package.name}@${f.package.version}` : f.id, baseSha);
            const pkg = f.package ? { name: f.package.name, version: f.package.version } : undefined;
            let predicate: z_input;
            let oracles: OracleVerdict[];
            let reason: string;
            const debate = debates.get(findingKey(f));
            if (item.fastpath) {
              oracles = [item.fastpath.verdict];
              reason = item.fastpath.verdict.detail;
              predicate = { kind: "assessment", statementId: sid, finding: findingRef(f, pkg), decision: "not_affected", justification: "component_not_present", impactStatement: reason, oracles: oracles.map(pickOracle), run: { omegaRunId: nightId, step: "record", idempotencyKey: `lc:${f.id}:${sha7}` } };
            } else {
              const promotionOracles = [...(byFinding.get(findingKey(f)) ?? []), ...(sonarPromotion.get(f.id) ?? [])];
              // Unknown SonarQube answers are recorded on the statement but do not enter promotion.
              oracles = [...promotionOracles, ...(sonarRecorded.get(f.id) ?? [])];
              const outcome = await promote({ statementId: sid, findingId: f.id, baseSha, verdicts: promotionOracles, now, ...(debate?.outcome === "contested" ? { contested: contestedReason(debate) } : {}) });
              const sym = symbolsFor(f.id, f.aliases);
              const entries = sym ? sym.entryPoints.map((e) => (e === "default" ? `${sym.package}()` : `${sym.package}.${e}`)).join(", ") : "the vulnerable functions";
              reason = outcome.status === "not_affected"
                ? `The app never calls ${entries}: ${promotionOracles.map((v) => `${v.oracle} says ${v.detail}`).join("; ")}.`
                : outcome.status === "affected"
                  ? (f.fixedVersion ? `Upgrade ${f.package?.name} to ${f.fixedVersion} or later. ${outcome.reason}` : `No fixed version is published yet; review the call sites in the evidence. ${outcome.reason}`)
                  : `Not enough agreeing evidence yet: ${outcome.reason}`;
              predicate = {
                kind: "assessment", statementId: sid, finding: findingRef(f, pkg), decision: outcome.status,
                ...(outcome.status === "not_affected" ? { justification: "vulnerable_code_not_in_execute_path" as const, impactStatement: reason } : { reason }),
                oracles: oracles.map(pickOracle),
                promotion: { contract: "lc-vex-v1", quorumMet: outcome.status === "not_affected", refuted: outcome.status === "affected", freshUntil: new Date(now.getTime() + 24 * 3600_000).toISOString() },
                run: { omegaRunId: nightId, step: "record", idempotencyKey: `lc:${f.id}:${sha7}` },
              };
            }
            const prior = latest.get(shared ? findingKey(f) : f.id);
            let leaf: number | null = null;
            const priorSeen = prior ? Math.max(0, ...prior.statement.predicate.oracles.map((o) => Date.parse(o.observedAt))) : 0;
            if (prior && prior.statement.predicate.statementId === sid && prior.statement.predicate.decision === predicate.decision && now.getTime() - priorSeen < REPROOF_AFTER_MS) {
              leaf = prior.leaf; // same commit, same answer, evidence still fresh: keep the existing receipt
            } else {
              const supersedes = prior && prior.statement.predicate.statementId !== sid ? prior.statement.predicate.statementId : undefined;
              if (supersedes && prior!.statement.predicate.decision !== predicate.decision) {
                const stmt = statement({ ...predicate, supersedes });
                leaf = log.append(signStatement(stmt, deps.privateKey)).index;
                log.append(signStatement(statement({ kind: "withdrawal", statementId: sid, finding: findingRef(f, pkg), decision: "withdrawn", supersedes, replacedBy: sid, reason: `answer changed from ${prior!.statement.predicate.decision} to ${predicate.decision}` }), deps.privateKey));
              } else {
                leaf = log.append(signStatement(statement(predicate), deps.privateKey)).index;
              }
            }
            rows.push({
              id: f.id, aliases: f.aliases, package: f.package?.name ?? "", version: f.package?.version ?? "", path: item.path,
              decision: predicate.decision, ...(predicate.justification ? { justification: predicate.justification } : {}), reason,
              oracles: oracles.map((v) => ({ oracle: v.oracle, kind: v.kind, verdict: v.verdict, detail: v.detail, evidenceRef: v.evidenceRef })),
              leaf, statementId: sid, rank: item.rank, reasons: item.reasons,
              ...(debate ? { debate: { outcome: debate.outcome, transcript: debate.transcriptPath, rounds: debate.rounds, challenger: debate.challenger, defender: debate.defender } } : {}),
            });
          }
          // An old "affected" answer whose version left the lockfile and the scan is now "fixed".
          const scout = plan.steps.find((x) => x.stepId === "scout")!.result as unknown as { findings: ScoutFinding[]; skipped: string[] };
          const lock = readLock(targetDir);
          const fixed: NonNullable<NightSummary["fixed"]> = [];
          for (const p of planFixed({ latest, findings: scout.findings.map((x) => ({ id: x.finding.id, package: x.finding.package ?? null })), scan: { succeeded: true, skipped: scout.skipped }, lock, baseSha, now })) {
            const pkg = { name: p.finding.package!.name, version: p.finding.package!.version };
            const run = { omegaRunId: nightId, step: "record", idempotencyKey: `lc:${p.finding.id}:${sha7}` };
            // The withdrawal first: it has no time in it, so a restart between the two cannot write it twice.
            log.append(signStatement(statement({ ...p.withdrawal, finding: findingRef(p.finding, pkg) }), deps.privateKey));
            log.append(signStatement(statement({ kind: "assessment", statementId: p.statementId, finding: findingRef(p.finding, pkg), decision: "fixed", supersedes: p.supersedes, reason: p.reason, evidence: p.evidence, run }), deps.privateKey));
          }
          // Read back from the log, so a restarted step still names what the first try wrote.
          for (const [key, { statement: s }] of latestStatements(log, [deps.publicKey])) {
            const p = s.predicate;
            if (p.decision !== "fixed" || key !== findingKey(p.finding) || p.run?.omegaRunId !== nightId || !p.finding.package) continue;
            fixed.push({ id: p.finding.id, package: p.finding.package.name, from: p.finding.package.version, to: lockedVersion(lock, p.finding.package.name), reason: p.reason ?? "" });
          }
          await pauseIfAsked(deps, "record");
          return { result: JSON.parse(JSON.stringify({ rows, fixed })) };
        },
      },
      {
        stepId: "fix", stepKind: "activity", metadata: meta,
        handler: async (ctx) => {
          const mode = deps.fix ?? "local";
          const { rows } = recorded(ctx.priorResults["record"]);
          const results: UpgradeResult[] = [];
          const priorTirion = ctx.priorResults["tirion-refute"] as unknown as { ran?: boolean; ready?: boolean; ledger?: LedgerState } | undefined;
          const ledger = new BudgetLedger(priorTirion?.ledger ?? { capUsd: cfg.budgetUsd, entries: [] });
          if (mode === "off") return { result: { results: [], ledger: ledger.state() } };
          const tirionReady = tirionWanted && (priorTirion?.ready ?? priorTirion?.ran ?? false);
          const fixTirion = deps.tirionFix ?? tirionFix;
          const before = triage.items.map((i) => i.finding.id);
          const done = new Set<string>();
          for (const leaf of log.leaves()) {
            const r = verifyEnvelope(leaf.envelope, [deps.publicKey]);
            if (!r.ok) continue;
            const st = Statement.safeParse(JSON.parse(r.payload.toString("utf8")));
            if (st.success && st.data.predicate.kind === "fix") done.add(st.data.predicate.statementId);
          }
          // Work the affected findings in rank order.
          const ordered = [...rows].sort((a, b) => a.rank - b.rank);
          for (const row of ordered) {
            const item = triage.items.find((i) => i.finding.id === row.id);
            if (row.decision !== "affected" || !item?.finding.fixedVersion || done.has(row.statementId)) continue;
            const useTirion = tirionReady && ledger.fits(DEFAULT_COST_USD.assess);
            let reservedTirionRuns = 0;
            const mayRunTirion = (): boolean => {
              if (!ledger.fits(DEFAULT_COST_USD.assess * (reservedTirionRuns + 1))) return false;
              reservedTirionRuns++;
              return true;
            };
            const attempt = {
              root, targetDir, baseSha, finding: item.finding, before,
              scanBranch: deps.scanBranch ?? (async () => { throw new Error("no scanner for the branch (offline run)"); }),
              ...(deps.exec ? { exec: deps.exec } : {}),
              ...(deps.bins?.git ? { gitBin: deps.bins.git } : {}),
              ...(deps.bins?.gh ? { ghBin: deps.bins.gh } : {}),
              openPr: mode === "pr" && deps.github ? deps.github : null,
              mode,
              ...(cfg.sonar?.projectKey ? { sonar: { projectKey: cfg.sonar.projectKey, ...(deps.sonarToken?.trim() ? { token: deps.sonarToken.trim() } : {}) } } : {}),
              ...(deps.sonarFetch ? { gateFetch: deps.sonarFetch } : {}),
              ...(deps.sleep ? { sleep: deps.sleep } : {}),
              ...(useTirion ? { tirion: fixTirion, repo: cfg.repoUrl, promptsDir, tirionOutDir: join(root, "prompts", "out"), mayRunTirion, lessons: await adviceFor(root, "fixer", item.finding.package?.name, deps.now()) } : {}),
            };
            let res: UpgradeResult;
            try {
              res = await upgradeFix(attempt);
            } catch (e) {
              // One broken upgrade must not cost the night its tree head, feed and report.
              // The full error stays in the local run log; the signed statement carries no machine details.
              // No fix statement is written, so a later assessment tries again.
              opts.log.write("fix.failed", { finding: row.id, error: e instanceof Error ? e.message : String(e) });
              for (let run = 0; run < reservedTirionRuns; run++) {
                ledger.record(`fix:${row.id}:${run + 1}`, DEFAULT_COST_USD.assess, "estimate; Tirion did not report a cost");
              }
              results.push({ findingId: row.id, branch: fixBranch(row.id, baseSha), commit: null, passed: false, stoppedAt: null, ladder: [], pullRequest: null, detail: "the upgrade could not be completed; see fix.failed in the run log", author: "npm", tirionSession: null, tirionRuns: reservedTirionRuns });
              continue;
            }
            for (let run = 0; run < (res.tirionRuns ?? 0); run++) recordTirion(ledger, `fix:${row.id}:${run + 1}`, res.tirionUsd?.[run] ?? null);
            results.push(res);
            const gate = res.ladder.find((x) => x.rung === "gate");
            if (mode === "pr" && deps.github && res.passed && gate?.pass && res.pullRequest && res.commit && item.finding.package) {
              // The night only asks. A person approves with `lucubra approvals approve <id>`.
              try {
                const request = await queueMerge(openInbox(root), {
                  ...deps.github, pullRequest: res.pullRequest, headSha: res.commit, findingId: row.id,
                  package: item.finding.package.name, version: res.version ?? item.finding.fixedVersion, gate: "OK", nightId,
                }, deps.now());
                opts.log.write("merge.queued", { finding: row.id, pullRequest: res.pullRequest, request: request.id });
              } catch (e) {
                opts.log.write("merge.queue_failed", { finding: row.id, error: e instanceof Error ? e.message : String(e) });
              }
            }
            log.append(signStatement(statement({
              kind: "fix", statementId: row.statementId, finding: findingRef(item.finding, item.finding.package ? { name: item.finding.package.name, version: item.finding.package.version } : undefined),
              decision: res.passed ? "deferred" : "refused",
              ladder: res.ladder.map((r) => ({ rung: r.rung, pass: r.pass, ...(r.artifactSha256 ? { artifactSha256: r.artifactSha256 } : {}) })),
              ...(res.pullRequest ? { pullRequest: res.pullRequest } : {}),
              reason: res.detail,
              run: { omegaRunId: nightId, step: "fix", idempotencyKey: `lc:${row.id}:${sha7}` },
            }), deps.privateKey));
          }
          return { result: JSON.parse(JSON.stringify({ results, ledger: ledger.state() })) };
        },
      },
      {
        stepId: "learn", stepKind: "activity", metadata: meta,
        handler: async (ctx) => {
          const debates = (ctx.priorResults["tirion-refute"] as unknown as { debates?: DebateRow[] }).debates ?? [];
          const { results } = ctx.priorResults["fix"] as unknown as { results: UpgradeResult[] };
          const fixes = results.flatMap((result) => {
            const f = triage.items.find((i) => i.finding.id === result.findingId)?.finding;
            return f?.package && f.fixedVersion ? [{ result, package: f.package.name, targetVersion: result.version ?? f.fixedVersion }] : [];
          });
          return { result: JSON.parse(JSON.stringify(await learnFrom(root, debates, fixes, deps.now()))) };
        },
      },
      {
        stepId: "publish", stepKind: "activity", metadata: meta,
        handler: async (ctx) => {
          const { rows } = recorded(ctx.priorResults["record"]);
          const latest = latestStatements(log, [deps.publicKey]);
          const vexStatements: VexStatement[] = [];
          const commitOf = (x: Statement) => JSON.stringify(x.subject[0]!.digest);
          for (const [key, { statement, leaf }] of latest) {
            const p = statement.predicate;
            // One entry per package version, and only for the commit this advisory was last checked on.
            if (key !== findingKey(p.finding) || commitOf(statement) !== commitOf(latest.get(p.finding.id)!.statement)) continue;
            if (!["not_affected", "affected", "fixed", "under_investigation"].includes(p.decision)) continue;
            const commit = "gitCommit" in statement.subject[0]!.digest ? statement.subject[0]!.digest.gitCommit : baseSha;
            const finding = Finding.parse({ source: p.finding.source, id: p.finding.id, aliases: p.finding.aliases ?? [], severity: p.finding.severity ?? "UNKNOWN", ...(p.finding.package ? { package: { ecosystem: "npm", ...p.finding.package } } : {}) });
            vexStatements.push(buildVexStatement({
              statementId: p.statementId, finding, product: `${cfg.product}@${commit.slice(0, 7)}`,
              status: p.decision as "not_affected" | "affected" | "fixed" | "under_investigation",
              ...(p.justification ? { justification: p.justification } : {}),
              ...(p.impactStatement ? { impactStatement: p.impactStatement } : {}),
              ...(p.decision === "affected" ? { actionStatement: p.reason ?? "Upgrade to a fixed version." } : {}),
              assessedAt: [...p.oracles, ...p.evidence].map((o) => o.observedAt).sort(byCodeUnit).at(-1) ?? deps.now().toISOString(),
              notes: { evidence: [...p.oracles.map((o) => o.evidenceRef), ...p.evidence.map((x) => x.ref)], receiptLeaf: leaf, supersedes: p.supersedes ?? null },
            }));
          }
          const sth = log.writeTreeHead(deps.privateKey, deps.now());
          const vexPath = join(root, cfg.vexFile);
          mkdirSync(dirname(vexPath), { recursive: true });
          const doc = buildVexDocument(vexStatements, { id: `${cfg.vexUrl ?? `${cfg.repoUrl}/blob/main/${cfg.vexFile}`}#${opts.date}`, author: cfg.author, publishedAt: deps.now().toISOString(), version: log.treeHeads().length });
          writeFileSync(vexPath, serializeVex(doc));
          const vexctl = await vexctlRoundTrip(vexPath, { ...(deps.exec ? { exec: deps.exec } : {}), ...(deps.bins?.vexctl ? { bin: deps.bins.vexctl } : {}) });
          const grype = await grypeWithVex(targetDir, vexPath, { ...(deps.exec ? { exec: deps.exec } : {}), ...(deps.bins?.grype ? { bin: deps.bins.grype } : {}) });
          const v = verifyLog(root, [deps.publicKey]);
          const tirionRes = (ctx.priorResults["tirion-refute"] as unknown as { detail: string; ledger: LedgerState } | undefined)
            ?? { detail: "tirion refuter did not run", ledger: { capUsd: cfg.budgetUsd, entries: [] } };
          const rawFix = ctx.priorResults["fix"] as unknown as { results?: UpgradeResult[]; ledger?: LedgerState } | UpgradeResult[] | undefined;
          const fixes = Array.isArray(rawFix) ? rawFix : rawFix?.results ?? [];
          // The fix ledger starts from the tirion-refute ledger, so it already
          // includes the refuter spend and adds the Tirion fix runs.
          const spendLedger = !Array.isArray(rawFix) && rawFix?.ledger ? rawFix.ledger : tirionRes.ledger;
          const sonarTaint = (ctx.priorResults["sonar-taint"] as unknown as SonarTaintSummary | undefined)
            ?? { ran: false, detail: "SonarQube taint step did not run", verdicts: [] };
          const sonarGate = (ctx.priorResults["sonar-gate"] as unknown as SonarGateSummary | undefined)
            ?? { ran: false, status: "unknown", detail: "SonarQube gate step did not run", openIssues: {} };
          const summary: NightSummary = {
            date: opts.date, baseSha, generatedAt: deps.now().toISOString(), findings: rows, skipped: triage.dropped,
            treeHead: { size: sth.size, rootHash: sth.rootHash, timestamp: sth.timestamp },
            verify: { ok: v.ok, failures: v.failures, warnings: v.warnings },
            vexFile: cfg.vexFile, vexctl, grype,
            budget: { capUsd: cfg.budgetUsd, spentUsd: spendLedger.entries.reduce((s, e) => s + e.usd, 0) },
            tirion: tirionRes.detail,
            fixes,
            sonarTaint,
            sonarGate,
            lessons: ctx.priorResults["learn"] as unknown as LessonsSummary,
            ...(recorded(ctx.priorResults["record"]).fixed.length ? { fixed: recorded(ctx.priorResults["record"]).fixed } : {}),
            // Replaced by runCycle after the log is complete; a replayed publish must not be trusted for this.
            beliefs: { path: join(".omega", "beliefs.json"), ok: false, detail: "belief index has not been rebuilt yet" },
          };
          return { result: JSON.parse(JSON.stringify(summary)) };
        },
      },
    ];
    const assess = await runOmegaDurableTaskEpoch({ taskId: ASSESS_TASK, epochId: assessEpoch, journal, steps, takeOverStepIds: await orphanedSteps(journal, ASSESS_TASK, assessEpoch) });
    opts.log.write("epoch", { task: ASSESS_TASK, epoch: assessEpoch, status: assess.status, steps: assess.steps.map((s) => ({ step: s.stepId, status: s.status, replayed: s.replayed, error: s.error })) });
    // The log is authoritative; the belief index is rebuilt from it after every assess, success or failure.
    const beliefs = await rebuildBeliefIndex(deps, log);
    let summary: NightSummary | null = null;
    if (assess.status === "succeeded") {
      // Written on every cycle, replayed or not, so each night has its own summary and report.
      summary = { ...(assess.steps.find((s) => s.stepId === "publish")!.result as unknown as NightSummary), date: opts.date, beliefs };
      const merges = await pendingMerges(root, deps.now()).catch(() => []);
      if (merges.length) summary.mergeRequests = merges;
      mkdirSync(join(root, "runs"), { recursive: true });
      writeFileSync(join(root, "runs", `${opts.date}.summary.json`), JSON.stringify(summary, null, 2) + "\n");
      writeReport(root, summary);
    }
    return { nightId, cycle: opts.cycle, baseSha, plan, assess, summary };
  } finally {
    journal.close();
  }
}

type z_input = Parameters<typeof buildStatement>[2] & { decision: AssessmentPredicate["decision"]; justification?: VexJustification };

/** One advisory in one version of one package. */
function findingKey(f: { id: string; package?: { name: string; version: string } | null | undefined }): string {
  return `${f.id}|${f.package?.name}@${f.package?.version}`;
}

function findingRef(f: Finding, pkg: { name: string; version: string } | undefined) {
  return { source: f.source, id: f.id, severity: f.severity, aliases: f.aliases, ...(f.rule ? { rule: f.rule } : {}), ...(pkg ? { package: pkg } : {}) };
}

/** The record step's result. Journals from before "fixed" answers hold the rows alone. */
function recorded(x: unknown): { rows: FindingRow[]; fixed: NonNullable<NightSummary["fixed"]> } {
  return Array.isArray(x) ? { rows: x as FindingRow[], fixed: [] } : (x as { rows: FindingRow[]; fixed: NonNullable<NightSummary["fixed"]> });
}

function pickOracle(v: OracleVerdict) {
  return { oracle: v.oracle, kind: v.kind, verdict: v.verdict, evidenceRef: v.evidenceRef, observedAt: v.observedAt };
}

export interface NightOptions {
  date: string;
  hours: number;
  intervalMin: number;
  sleep?: (ms: number) => Promise<void>;
  /** Pull main before each cycle. */
  pull?: () => void;
}

/**
 * The whole night: one Omega durable run record, cycles until `hours` have
 * passed since the night first started (a restarted process keeps the
 * original start time from the run store).
 */
export async function runNight(deps: NightDeps, opts: NightOptions): Promise<{ cycles: CycleResult[]; runId: string }> {
  nightLabel(opts.date);
  const log = new RunLog(deps.root, opts.date, deps.now);
  mkdirSync(join(deps.root, ".omega"), { recursive: true });
  const store = await SqliteDurableRunStore.open(join(deps.root, ".omega", "runs.sqlite"));
  const nightId = `night:${opts.date}`;
  const agent = { id: "lucubra-night", name: "Lucubra night desk", instructions: "Scout, triage, prove reachability, publish evidence-carrying OpenVEX.", model: "echo" };
  const isNight = (r: { metadata?: Record<string, unknown> }) => r.metadata?.["nightId"] === nightId;
  let run = (await store.list()).find(isNight);
  if (!run) {
    run = (await store.createIfAbsent({ agent, input: { input: nightId }, status: "running", metadata: { nightId, startedAt: deps.now().toISOString(), hours: opts.hours } }, (records) => records.some(isNight)))
      ?? (await store.list()).find(isNight)!;
  }
  const startedAt = Date.parse(String(run.metadata?.["startedAt"]));
  const endAt = startedAt + opts.hours * 3600_000;
  const interval = opts.intervalMin * 60_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  log.write("night.resume", { runId: run.id, nightId, startedAt: new Date(startedAt).toISOString(), until: new Date(endAt).toISOString(), pid: process.pid });
  const cycles: CycleResult[] = [];
  try {
    for (;;) {
      const now = deps.now().getTime();
      const cycle = Math.max(0, Math.floor((now - startedAt) / Math.max(interval, 1)));
      if (opts.pull) {
        try { opts.pull(); } catch (e) { log.write("pull.failed", { error: (e as Error).message }); }
      }
      log.write("cycle.start", { cycle });
      let res: CycleResult;
      try {
        res = await runCycle(deps, { date: opts.date, cycle, log });
      } catch (e) {
        log.write("cycle.error", { cycle, error: (e as Error).message });
        await store.checkpoint(run.id, { status: "running", reason: `cycle ${cycle} error`, metadata: { error: (e as Error).message } });
        if (deps.now().getTime() + interval > endAt) break;
        await sleep(interval);
        continue;
      }
      cycles.push(res);
      const decisions = res.summary ? Object.fromEntries(res.summary.findings.map((f) => [f.id, f.decision])) : {};
      log.write("cycle.end", { cycle, baseSha: res.baseSha, plan: res.plan.status, assess: res.assess?.status ?? "skipped", replayed: res.assess?.steps.every((s) => s.replayed) ?? false, decisions, treeSize: res.summary?.treeHead?.size ?? null, verify: res.summary?.verify.ok ?? null });
      await store.checkpoint(run.id, { status: "running", reason: `cycle ${cycle} ${res.assess?.status ?? "plan failed"}`, metadata: { cycle, baseSha: res.baseSha } });
      const next = startedAt + (cycle + 1) * interval;
      if (next >= endAt || opts.hours <= 0) break;
      const wait = Math.max(0, next - deps.now().getTime());
      log.write("sleep", { ms: wait });
      await sleep(wait);
    }
    await store.update(run.id, { status: "succeeded", endedAt: deps.now().toISOString() });
    log.write("night.end", { runId: run.id, cycles: cycles.length });
    return { cycles, runId: run.id };
  } finally {
    store.close();
  }
}

/** Scout from a saved OSV-Scanner JSON file (or a live run when no file is given). */
export function scoutFromFile(path: string): () => Promise<{ findings: ScoutFinding[]; skipped: string[] }> {
  return async () => parseOsvScannerJson(JSON.parse(readFileSync(path, "utf8")));
}
