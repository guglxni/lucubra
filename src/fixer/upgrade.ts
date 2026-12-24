/**
 * Upgrade fixer (PLAN T-042). For an affected finding with a published fix, it
 * prepares a git worktree on the branch lc/<id>/<sha7>, writes the change, then
 * commits and runs the ladder rungs that need no account: diff policy, the
 * upgrade form of the repro rung (advisory gone, nothing new), the target's own
 * test suite, and changed-line coverage.
 *
 * The change is written either by Tirion (when the tirion option is supplied)
 * or by the deterministic npm path. Tirion may adapt the app and add one
 * regression test; Lucubra validates the changed paths, installs the lock file
 * and runs every check. The SonarQube gate runs after the pull request exists.
 *
 * Nothing leaves the machine unless openPr is set: then it pushes the branch
 * and opens a pull request with `gh api`. It never merges.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixBranch, type Finding, type RungResult } from "../contracts.ts";
import { runLadder, type Rung } from "../verify/ladder.ts";
import { diffPolicyRung, DEFAULT_POLICY } from "../verify/diff.ts";
import { coverageRung } from "../verify/coverage.ts";
import { parseVitestJson, suiteRung, upgradeReproRung, type VitestRunner } from "../verify/tests.ts";
import { gateRung, type GateFetch } from "../verify/gate.ts";
import { VITEST_BIN } from "../probe/run.ts";
import { defaultExec, type Exec } from "../util/exec.ts";
import type { ScoutFinding } from "../scout/osv.ts";
import { systemBin } from "../util/bin.ts";
import type { TirionFix } from "../tirion/fixer.ts";

export interface UpgradeResult {
  findingId: string;
  branch: string;
  commit: string | null;
  passed: boolean;
  stoppedAt: string | null;
  ladder: RungResult[];
  pullRequest: number | null;
  detail: string;
  /** The version on the branch, which can be newer than the advisory's first fixed version. */
  version?: string;
  /** Absent in summaries written before the Tirion fixer existed. */
  author?: "tirion" | "npm";
  tirionSession?: string | null;
  tirionRuns?: number;
  /** Cost of each Tirion run as Tirion reported it; null where it did not say. */
  tirionUsd?: (number | null)[];
}

export interface UpgradeOptions {
  root: string;
  targetDir: string;
  baseSha: string;
  finding: Finding;
  /** Advisory ids the scout reported on the base commit. */
  before: string[];
  /** Scan the worktree's target app and return the advisory ids it still has. */
  scanBranch: (worktreeTarget: string) => Promise<ScoutFinding[]>;
  exec?: Exec;
  vitest?: VitestRunner;
  openPr?: { owner: string; repo: string } | null;
  git?: (args: string[], cwd: string) => string;
  /** Explicit git binary for the default runner; an injected git function wins. */
  gitBin?: string;
  /** Explicit gh binary for pull request creation. */
  ghBin?: string;
  /** Optional Tirion author. Without it, the deterministic npm path is used. */
  tirion?: TirionFix;
  /** Context for the real tirionFix; an injected fake can ignore these. */
  repo?: string;
  promptsDir?: string;
  tirionOutDir?: string;
  /** Advice from earlier nights for the Tirion author. Data only; no check reads it. */
  lessons?: string[];
  /** "local" leaves the gate unjudged; "pr" polls it after the pull request exists. */
  mode?: "local" | "pr";
  /** SonarQube project for the gate rung. Token is optional for public projects. */
  sonar?: { projectKey: string; token?: string };
  gateFetch?: GateFetch;
  /** Poll delay for the gate; injected in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Budget check before each Tirion run; false falls back to the npm path. */
  mayRunTirion?: () => boolean;
}

export const defaultGit = (args: string[], cwd: string, bin?: string) => execFileSync(bin ?? systemBin("git"), args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

type Git = (args: string[], cwd: string) => string;
type Xyz = [number, number, number];

/** Strict x.y.z only. A prerelease tag or any other shape stops the follow-up. */
function parseXyz(v: string): Xyz | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareXyz(a: Xyz, b: Xyz): number {
  for (let i = 0; i < 3; i++) {
    const d = a[i]! - b[i]!;
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** The exact version npm saved, for a restart on a branch that already has commits. */
function readInstalledVersion(targetDir: string, packageName: string): string | null {
  try {
    const doc = JSON.parse(readFileSync(join(targetDir, "package.json"), "utf8")) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const section = doc[field];
      if (!section || typeof section !== "object") continue;
      const v = (section as Record<string, unknown>)[packageName];
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    }
  } catch {
    // No package.json: fall through to node_modules.
  }
  try {
    const doc = JSON.parse(readFileSync(join(targetDir, "node_modules", packageName, "package.json"), "utf8")) as { version?: unknown };
    if (typeof doc.version === "string") return doc.version;
  } catch {
    // No installed package either.
  }
  return null;
}

/** True only when every declared copy of the package is exactly the expected version. */
function packageVersionIs(targetDir: string, packageName: string, expected: string): boolean {
  try {
    const doc = JSON.parse(readFileSync(join(targetDir, "package.json"), "utf8")) as Record<string, unknown>;
    let found = false;
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const section = doc[field];
      if (!section || typeof section !== "object") continue;
      const v = (section as Record<string, unknown>)[packageName];
      if (v === undefined) continue;
      found = true;
      if (typeof v !== "string" || v.trim() !== expected) return false;
    }
    return found;
  } catch {
    return false;
  }
}

/** Versions from the commits this fixer already made, oldest first. */
function commitVersions(log: string, packageName: string, findingId: string): string[] {
  const prefix = `Upgrade ${packageName} to `;
  const suffix = ` for ${findingId}`;
  const versions: string[] = [];
  const lines = log.split("\n").filter((l) => l.trim() !== "");
  for (const line of lines.reverse()) {
    const s = line.trim();
    if (!s.startsWith(prefix) || !s.endsWith(suffix)) continue;
    const v = s.slice(prefix.length, s.length - suffix.length);
    if (v !== "" && !/\s/.test(v)) versions.push(v);
  }
  return versions;
}

/** How many versions the branch already has, and which ones when git can say. */
function priorAttempts(git: Git, wt: string, baseSha: string, commit: string, packageName: string, findingId: string): { count: number; versions: string[] } {
  let versions: string[] = [];
  try {
    versions = commitVersions(git(["log", "--format=%s", `${baseSha}..${commit}`], wt), packageName, findingId);
  } catch {
    // Fall back to the installed version below.
  }
  let count = versions.length;
  try {
    const n = Number(git(["rev-list", "--count", `${baseSha}..${commit}`], wt).trim());
    if (Number.isInteger(n) && n > count) count = n;
  } catch {
    // The log count is enough.
  }
  return { count: Math.max(count, 1), versions };
}

/** Vitest JSON for the target app's own tests, rooted at the worktree's target. */
export function targetVitest(exec: Exec = defaultExec, timeoutMs = 10 * 60_000): VitestRunner {
  return async (cwd, files) => {
    const out = join(mkdtempSync(join(tmpdir(), "lc-suite-")), "vitest.json");
    const r = await exec(VITEST_BIN, ["run", "--root", cwd, "--reporter=json", "--outputFile", out, ...files], { cwd, timeoutMs });
    if (!existsSync(out)) throw new Error(r.spawnError ?? `vitest wrote no report (exit ${r.code}): ${r.stderr.trim().split("\n").slice(-2).join(" ")}`);
    return readFileSync(out, "utf8");
  };
}

interface StatusEntry {
  index: string;
  worktree: string;
  path: string;
}

/** Parse `git status --porcelain` (untracked included) into path and status columns. */
function parseStatus(out: string): StatusEntry[] {
  const entries: StatusEntry[] = [];
  for (const raw of out.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.length < 4) continue;
    const index = line[0]!;
    const worktree = line[1]!;
    let path = line.slice(3);
    const arrow = path.indexOf(" -> ");
    if (arrow !== -1) path = path.slice(arrow + 4);
    if (path.startsWith('"') && path.endsWith('"') && path.length >= 2) path = path.slice(1, -1);
    entries.push({ index, worktree, path });
  }
  return entries;
}

const TEST_PATH_RE = /(^|\/)(test|tests|__tests__)\//;
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const CODE_RE = /\.(?:[cm]?[jt]sx?|css|scss|html|vue|svelte)$/;
const SOURCE_DATA_RE = /(^|\/)(src|app|lib|server|routes|scripts)\/.*\.json$/;
const LOCK_BASENAMES = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "deno.lock"]);

function isTestPath(path: string): boolean {
  return TEST_PATH_RE.test(path) || TEST_FILE_RE.test(path);
}

function isLockPath(path: string): boolean {
  return LOCK_BASENAMES.has(path.split("/").pop() ?? "");
}

function isAppSource(path: string): boolean {
  if (isTestPath(path) || isLockPath(path) || path === "package.json") return false;
  return CODE_RE.test(path) || SOURCE_DATA_RE.test(path);
}

/**
 * Tirion may change package.json, app source, and test files under test/ that
 * did not exist in baseSha. Tests already in baseSha, lock files and everything
 * else are refused. Returns the refusal reason, or null when the change is
 * allowed.
 */
/** A loop, not a pattern: "/+$" takes quadratic time on a long run of slashes. */
function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}

function checkTirionChanges(
  entries: readonly StatusEntry[],
  targetRel: string,
  packageName: string,
  version: string,
  targetDir: string,
  testExistsInBase: (repoPath: string) => boolean,
  ownTests: Set<string>,
): string | null {
  if (!packageVersionIs(targetDir, packageName, version)) {
    return `package.json does not set ${packageName} to exactly ${version}`;
  }
  const prefix = targetRel ? `${withoutTrailingSlashes(targetRel)}/` : "";
  const problems: string[] = [];
  for (const e of entries) {
    let rel: string;
    if (!prefix) rel = e.path;
    else if (e.path === targetRel) rel = "";
    else if (e.path.startsWith(prefix)) rel = e.path.slice(prefix.length);
    else {
      problems.push(`${e.path}: outside the target app`);
      continue;
    }
    if (rel === "package.json") continue;
    if (isLockPath(rel)) {
      problems.push(`${e.path}: lock file changed`);
      continue;
    }
    if (isTestPath(rel)) {
      const isNew = (e.index === "?" && e.worktree === "?") || e.index === "A";
      if (rel.startsWith("test/") && (isNew || ownTests.has(e.path) || !testExistsInBase(e.path))) {
        ownTests.add(e.path);
        continue;
      }
      problems.push(`${e.path}: existing test changed`);
      continue;
    }
    if (!isAppSource(rel)) {
      problems.push(`${e.path}: not app source`);
      continue;
    }
    if (e.index === "D" || e.worktree === "D") {
      problems.push(`${e.path}: app source deleted`);
      continue;
    }
  }
  return problems.length ? problems.join("; ") : null;
}

function restoreWorktree(git: Git, wt: string): void {
  try { git(["reset", "--hard", "HEAD"], wt); } catch { /* best effort */ }
  try { git(["clean", "-fd"], wt); } catch { /* best effort */ }
}

/** Session id from the newest commit on the branch that Tirion wrote. */
function tirionSessionFromLog(log: string): string | null {
  const m = /^Written by Tirion, session (.+?)\.\s*$/m.exec(log);
  return m?.[1] ?? null;
}

function readTirionSession(git: Git, wt: string, baseSha: string, commit: string): string | null {
  try {
    return tirionSessionFromLog(git(["log", "--format=%B", `${baseSha}..${commit}`], wt));
  } catch {
    return null;
  }
}

const statusArgs = ["status", "--porcelain", "--untracked-files=all"];

type TirionAttempt =
  | { kind: "ok" }
  | { kind: "fallback" }
  | { kind: "deterministic" }
  | { kind: "refused"; detail: string };

const GATE_POLL_MS = 20_000;
const GATE_TIMEOUT_MS = 10 * 60_000;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Poll a specific pull request's quality gate. A missing gate (NONE) or an API
 * error is "no answer yet"; anything else is an answer. Green says a person may
 * merge.
 */
async function waitForPullRequestGate(opts: {
  projectKey: string;
  pullRequest: number;
  token?: string;
  fetchText?: GateFetch;
  sleep?: (ms: number) => Promise<void>;
}): Promise<RungResult> {
  const sleep = opts.sleep ?? defaultSleep;
  let waited = 0;
  let last = "";
  for (;;) {
    try {
      const r = await gateRung(opts.projectKey, opts.pullRequest, opts.token, opts.fetchText);
      if (!/^quality gate NONE\b/.test(r.detail)) {
        return r.pass ? { ...r, detail: `${r.detail}; ready for a person to merge` } : r;
      }
      last = r.detail;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    if (waited >= GATE_TIMEOUT_MS) break;
    await sleep(GATE_POLL_MS);
    waited += GATE_POLL_MS;
  }
  return {
    rung: "gate",
    pass: false,
    detail: `no SonarQube answer within 10 minutes${last ? ` (last: ${last})` : ""}`,
  };
}

/** Tirion's tests finish in well under a second on the fixed version. */
export const OLD_VERSION_TIMEOUT_MS = 90_000;
const TEST_PROVES_NOTHING = "the new test also passes on the old version, so it does not prove the fix";

/** New test files on the branch, relative to the target app. */
function addedTestFiles(git: Git, wt: string, baseSha: string, commit: string, targetRel: string): string[] {
  let out: string;
  try {
    out = git(["diff", "--name-status", `${baseSha}..${commit}`], wt);
  } catch {
    return [];
  }
  const prefix = targetRel ? `${withoutTrailingSlashes(targetRel)}/` : "";
  const files: string[] = [];
  for (const raw of out.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") continue;
    const [status, repoPath] = line.split("\t");
    if (!status?.startsWith("A") || !repoPath) continue;
    const rel = prefix ? (repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : null) : repoPath;
    if (rel && rel.startsWith("test/") && isTestPath(rel)) files.push(rel);
  }
  return files;
}

/**
 * Run Tirion's new tests against the old dependency in a scratch copy. This is
 * information for the morning report, never a rung and never a reason to stop.
 */
async function newTestOnOldVersion(opts: {
  git: Git;
  exec: Exec;
  wt: string;
  wtTarget: string;
  baseSha: string;
  targetRel: string;
  tests: string[];
}): Promise<string | null> {
  if (opts.tests.length === 0) return null;
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "lc-old-version-")));
  try {
    const copy = join(temp, "target-app");
    cpSync(opts.wtTarget, copy, {
      recursive: true,
      filter: (src) => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(src),
    });
    const rel = withoutTrailingSlashes(opts.targetRel.replaceAll("\\", "/"));
    const prefix = rel ? `${rel}/` : "";
    const baseFile = (name: string): string | null => {
      try {
        return opts.git(["show", `${opts.baseSha}:${prefix}${name}`], opts.wt);
      } catch {
        return null;
      }
    };
    const basePackage = baseFile("package.json");
    const baseLock = baseFile("package-lock.json");
    if (basePackage === null || baseLock === null) {
      return "could not check the new test on the old version: the base package.json or package-lock.json is missing";
    }
    writeFileSync(join(copy, "package.json"), basePackage);
    writeFileSync(join(copy, "package-lock.json"), baseLock);
    const ci = await opts.exec("npm", ["ci", "--ignore-scripts"], { cwd: copy, timeoutMs: 10 * 60_000 });
    if (ci.spawnError || ci.code !== 0) {
      return `could not check the new test on the old version: npm ci failed: ${ci.spawnError ?? ci.stderr.trim().split("\n").slice(-2).join(" ")}`;
    }
    const started = Date.now();
    let raw: string;
    try {
      raw = await targetVitest(opts.exec, OLD_VERSION_TIMEOUT_MS)(copy, opts.tests);
    } catch (e) {
      // The same test finished in the ladder's suite rung, so running out of time here is the bug itself.
      if (Date.now() - started >= OLD_VERSION_TIMEOUT_MS) return `the new test does not finish on the old version within ${OLD_VERSION_TIMEOUT_MS / 1000} seconds`;
      throw e;
    }
    const result = parseVitestJson(raw);
    if (result.numTotalTests === 0) return "could not check the new test on the old version: vitest ran no tests";
    return result.numFailedTests > 0 || !result.success
      ? "the new test fails on the old version"
      : TEST_PROVES_NOTHING;
  } catch (e) {
    return `could not check the new test on the old version: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function pullRequestNumber(raw: string): number | null {
  const text = raw.trim();
  if (text === "") return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const n = (row as { number?: unknown }).number;
      if (typeof n === "number" && Number.isInteger(n) && n > 0) return n;
    }
  } catch {
    // gh may have been asked for a bare number.
  }
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function upgradeFix(o: UpgradeOptions): Promise<UpgradeResult> {
  const f = o.finding;
  const git: Git = o.git ?? ((args: string[], cwd: string) => defaultGit(args, cwd, o.gitBin));
  const exec = o.exec ?? defaultExec;
  const branch = fixBranch(f.id, o.baseSha);
  const mode = o.mode ?? (o.openPr ? "pr" : "local");
  const base = {
    findingId: f.id,
    branch,
    commit: null as string | null,
    passed: false,
    stoppedAt: null as string | null,
    ladder: [] as RungResult[],
    pullRequest: null as number | null,
    author: "npm" as "tirion" | "npm",
    tirionSession: null as string | null,
    tirionRuns: 0,
  };
  if (!f.package || !f.fixedVersion) return { ...base, detail: "no published fix to upgrade to" };
  const pkg = f.package;
  const rel = o.targetDir.startsWith(o.root) ? o.targetDir.slice(o.root.length).replace(/^\/+/, "") : o.targetDir;
  const wt = join(o.root, "wt", `${f.id}-${o.baseSha.slice(0, 7)}`);
  mkdirSync(join(o.root, "wt"), { recursive: true });
  if (!existsSync(wt)) {
    try {
      // Keep commits when the branch already exists, for example after a restart.
      git(["worktree", "add", "-f", wt, branch], o.root);
    } catch {
      git(["worktree", "add", "-f", "-B", branch, wt, o.baseSha], o.root);
    }
  }
  const wtTarget = join(wt, rel);

  const install = async (version: string): Promise<string | null> => {
    const npm = await exec("npm", ["install", `${pkg.name}@${version}`, "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: wtTarget, timeoutMs: 10 * 60_000 });
    if (npm.spawnError || npm.code !== 0) return `npm install ${pkg.name}@${version} failed: ${npm.spawnError ?? npm.stderr.trim().split("\n").slice(-2).join(" ")}`;
    return null;
  };

  let author: "tirion" | "npm" = "npm";
  let tirionSession: string | null = null;
  let tirionRuns = 0;
  const tirionUsd: (number | null)[] = [];
  let tirionFailure: string | null = null;
  let installed = pkg.version;

  const testExistsInBase = (repoPath: string): boolean => {
    try {
      git(["cat-file", "-e", `${o.baseSha}:${repoPath}`], wt);
      return true;
    } catch {
      return false;
    }
  };
  const ownTests = new Set<string>();

  const commitVersion = (version: string, writtenByTirion: boolean): string => {
    git(rel ? ["add", "-A", rel] : ["add", "-A"], wt);
    // Lucubra's own commit: never signed with the operator's key, which at night may also wait for a passphrase.
    const args = ["-c", "user.name=Lucubra", "-c", "user.email=lucubra@users.noreply.github.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", `Upgrade ${pkg.name} to ${version} for ${f.id}`];
    if (writtenByTirion) args.push("-m", `Written by Tirion, session ${tirionSession ?? "unknown"}.`);
    git(args, wt);
    return git(["rev-parse", "HEAD"], wt);
  };

  const hasChanges = (): boolean => parseStatus(git(statusArgs, wt)).length > 0;

  const tryTirion = async (version: string, correction: { rung: string; detail: string } | null): Promise<TirionAttempt> => {
    if (!o.tirion) return { kind: "deterministic" };
    if (tirionRuns >= 2) {
      restoreWorktree(git, wt);
      return { kind: "fallback" };
    }
    if (o.mayRunTirion && !o.mayRunTirion()) {
      restoreWorktree(git, wt);
      return { kind: "fallback" };
    }
    tirionRuns++;
    let res: Awaited<ReturnType<TirionFix>>;
    try {
      res = await o.tirion({
        finding: f,
        repo: o.repo ?? "",
        baseSha: o.baseSha,
        worktree: wt,
        targetDir: wtTarget,
        branch,
        packageName: pkg.name,
        installedVersion: installed,
        targetVersion: version,
        promptsDir: o.promptsDir ?? join(o.root, "prompts"),
        outDir: o.tirionOutDir ?? join(o.root, "prompts", "out"),
        correction,
        ...(o.lessons ? { lessons: o.lessons } : {}),
        ...(o.exec ? { exec: o.exec } : {}),
      });
    } catch (e) {
      res = { ok: false, changed: [], why: "", sessionId: null, error: e instanceof Error ? e.message : String(e) };
    }
    tirionUsd.push(res.usd ?? null);
    if (res.sessionId) tirionSession = res.sessionId;
    if (!res.ok) {
      tirionFailure = `tirion could not write the fix: ${res.error ?? "unknown error"}`;
      restoreWorktree(git, wt);
      return { kind: "fallback" };
    }
    const problem = checkTirionChanges(parseStatus(git(statusArgs, wt)), rel, pkg.name, version, wtTarget, testExistsInBase, ownTests);
    if (problem) {
      restoreWorktree(git, wt);
      return { kind: "refused", detail: `tirion change refused: ${problem}` };
    }
    author = "tirion";
    return { kind: "ok" };
  };

  const applyVersion = async (version: string, attempt: TirionAttempt): Promise<string | null> => {
    if (attempt.kind === "ok") {
      // Tirion already wrote package.json; this only writes the lock file.
      const npm = await exec("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: wtTarget, timeoutMs: 10 * 60_000 });
      if (npm.spawnError || npm.code !== 0) {
        restoreWorktree(git, wt);
        return `npm install after the Tirion change failed: ${npm.spawnError ?? npm.stderr.trim().split("\n").slice(-2).join(" ")}`;
      }
      return null;
    }
    const failure = await install(version);
    if (failure) restoreWorktree(git, wt);
    return failure;
  };

  const resultWith = (over: Partial<UpgradeResult>): UpgradeResult => ({
    findingId: f.id,
    branch,
    commit,
    passed: false,
    stoppedAt: null,
    ladder: [],
    pullRequest: null,
    detail: "",
    author,
    tirionSession,
    tirionRuns,
    tirionUsd,
    ...over,
  });

  let commit = git(["rev-parse", "HEAD"], wt);
  const restart = commit !== o.baseSha;
  let attempts: number;
  const tried: string[] = [];
  if (!restart) {
    // A killed run may have left Tirion's half-made edits behind.
    restoreWorktree(git, wt);
    if (o.tirion && existsSync(join(wtTarget, "package-lock.json"))) {
      // Tirion reads the installed (old) package; without it, it looks for the source outside the worktree.
      await exec("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: wtTarget, timeoutMs: 10 * 60_000 });
    }
    const first = await tryTirion(f.fixedVersion, null);
    if (first.kind === "refused") {
      return resultWith({ commit: null, stoppedAt: "tirion", detail: first.detail, author, tirionSession, tirionRuns });
    }
    const failure = await applyVersion(f.fixedVersion, first);
    if (failure) return { ...base, commit: null, author, tirionSession, tirionRuns, tirionUsd, detail: `${failure}${tirionFailure ? `; ${tirionFailure}` : ""}` };
    installed = f.fixedVersion;
    attempts = 1;
    tried.push(installed);
    commit = commitVersion(installed, first.kind === "ok");
  } else {
    // Restart: the branch already has one or more commits, so continue from the
    // version installed there instead of reinstalling the first fixed version.
    // It also means Tirion already wrote the change: never call it again.
    const priorSession = readTirionSession(git, wt, o.baseSha, commit);
    if (priorSession !== null) {
      author = "tirion";
      tirionSession = priorSession;
    }
    if (existsSync(join(wtTarget, "package-lock.json")) && !existsSync(join(wtTarget, "node_modules"))) {
      const ci = await exec("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: wtTarget, timeoutMs: 10 * 60_000 });
      if (ci.spawnError || ci.code !== 0) return { ...base, commit, detail: `npm ci on ${branch} failed: ${ci.spawnError ?? ci.stderr.trim().split("\n").slice(-2).join(" ")}` };
    }
    const prior = priorAttempts(git, wt, o.baseSha, commit, pkg.name, f.id);
    attempts = prior.count;
    tried.push(...prior.versions);
    installed = readInstalledVersion(wtTarget, pkg.name) ?? tried[tried.length - 1] ?? f.fixedVersion;
    if (tried.length === 0) {
      if (installed === f.fixedVersion) tried.push(installed);
      else tried.push(f.fixedVersion, installed);
    }
  }

  let after: ScoutFinding[] = [];
  let scanError: string | null = null;
  const scan = async () => {
    try {
      after = await o.scanBranch(wtTarget);
      scanError = null;
    } catch (err) {
      after = [];
      scanError = err instanceof Error ? err.message : String(err);
    }
  };
  await scan();

  // The first fixed version can itself carry a newer advisory. Follow that
  // advisory's fixed version, at most three versions in total, without ever
  // going down or changing major. The rung still decides on the final scan.
  let followUpFailure: string | null = null;
  while (!scanError && attempts < 3) {
    const afterIds = new Set(after.map((s) => s.finding.id));
    if (afterIds.has(f.id)) break;
    const was = new Set(o.before);
    const added = after.filter((s) => !was.has(s.finding.id));
    if (added.length === 0) break;
    const current = parseXyz(installed);
    if (!current) break;
    const fixed: { raw: string; v: Xyz }[] = [];
    let follow = true;
    for (const s of added) {
      if (s.finding.package?.name !== pkg.name) { follow = false; break; }
      const raw = s.finding.fixedVersion;
      const v = raw ? parseXyz(raw) : null;
      if (!raw || !v) { follow = false; break; }
      fixed.push({ raw, v });
    }
    if (!follow) break;
    fixed.sort((a, b) => compareXyz(a.v, b.v));
    const highest = fixed[fixed.length - 1]!;
    if (compareXyz(highest.v, current) <= 0) break;
    if (highest.v[0] !== current[0]) break;
    const attempt = await tryTirion(highest.raw, null);
    if (attempt.kind === "refused") {
      return resultWith({ commit, stoppedAt: "tirion", detail: `${attempt.detail}; ${versionNote(installed, tried, pkg.name)}`, author, tirionSession, tirionRuns });
    }
    const failure = await applyVersion(highest.raw, attempt);
    if (failure) { followUpFailure = failure; break; }
    installed = highest.raw;
    attempts++;
    tried.push(installed);
    commit = commitVersion(installed, attempt.kind === "ok");
    await scan();
  }

  // Keep the author from any Tirion commit on the branch, even when a later
  // follow-up was written by the deterministic npm path.
  const branchSession = readTirionSession(git, wt, o.baseSha, commit);
  if (branchSession !== null) {
    author = "tirion";
    tirionSession = branchSession;
  }

  const finalVersion = installed;
  const triedNote = tried.length > 1 ? `; tried ${tried.join(", ")}` : "";
  const versionNoteText = `installed ${pkg.name}@${finalVersion}${triedNote}`;

  const rungsFor = (diff: string): Rung[] => [
    { name: "diff_policy", run: () => diffPolicyRung(diff, DEFAULT_POLICY) },
    {
      name: "repro",
      run: async () => {
        if (scanError) throw new Error(scanError);
        return upgradeReproRung(f.id, o.before, after.map((s) => s.finding.id));
      },
    },
    { name: "suite", run: () => suiteRung(wtTarget, o.vitest ?? targetVitest(exec)) },
    { name: "coverage", run: () => coverageRung(diff, "") },
  ];

  let diff = git(["diff", "-U0", `${o.baseSha}..${commit}`], wt);
  let ladder = await runLadder(rungsFor(diff));

  // One correction: a failed suite or diff policy goes back to the Tirion that
  // wrote the change, with the failing rung's detail. Then the whole ladder
  // runs again. Never more than two Tirion runs per finding. The closure keeps
  // TypeScript from narrowing author to its initial value.
  const mayCorrect = (() => author === "tirion")() && !restart && tirionRuns < 2 && (ladder.stoppedAt === "suite" || ladder.stoppedAt === "diff_policy");
  let correctionNote: string | null = null;
  if (mayCorrect) {
    const failing = ladder.results.at(-1)!;
    const correction = await tryTirion(installed, { rung: failing.rung, detail: failing.detail });
    if (correction.kind === "refused") {
      return resultWith({ commit, stoppedAt: "tirion", ladder: ladder.results, detail: `${correction.detail}; ${versionNoteText}`, author, tirionSession, tirionRuns });
    }
    if (correction.kind === "fallback" || correction.kind === "deterministic") {
      restoreWorktree(git, wt);
      correctionNote = "the correction did not run; kept the first commit and the first ladder result";
    } else if (!hasChanges()) {
      restoreWorktree(git, wt);
      correctionNote = "the correction changed nothing; kept the first commit and the first ladder result";
    } else {
      const correctionFailure = await applyVersion(installed, correction);
      if (correctionFailure) {
        restoreWorktree(git, wt);
        followUpFailure = [followUpFailure, correctionFailure].filter(Boolean).join("; ");
        correctionNote = "the correction failed; kept the first commit and the first ladder result";
      } else if (!hasChanges()) {
        restoreWorktree(git, wt);
        correctionNote = "the correction changed nothing; kept the first commit and the first ladder result";
      } else {
        commit = commitVersion(installed, correction.kind === "ok");
        await scan();
        diff = git(["diff", "-U0", `${o.baseSha}..${commit}`], wt);
        ladder = await runLadder(rungsFor(diff));
      }
    }
  }

  const proveNewTest = async (): Promise<string | null> =>
    author === "tirion" && ladder.results.some((r) => r.rung === "suite" && r.pass)
      ? newTestOnOldVersion({ git, exec, wt, wtTarget, baseSha: o.baseSha, targetRel: rel, tests: addedTestFiles(git, wt, o.baseSha, commit, rel) })
      : null;
  let oldVersionNote = await proveNewTest();

  // A test that also passes on the vulnerable version proves nothing, so Tirion
  // gets its one remaining run to write a better one. The first commit already
  // passed the ladder and stays the result unless the new commit passes too.
  if (oldVersionNote === TEST_PROVES_NOTHING && ladder.passed && !restart && tirionRuns < 2) {
    const kept = { commit, ladder, note: oldVersionNote };
    const second = await tryTirion(installed, {
      rung: "old_version_test",
      detail: `your new test also passes on ${pkg.name}@${pkg.version}, the vulnerable version, so it does not prove the fix. Read the vulnerable code in node_modules/${pkg.name}, then change the input so that the test fails there and passes on ${installed}. Keep the rest of the change.`,
    });
    if (second.kind === "ok" && hasChanges() && (await applyVersion(installed, second)) === null && hasChanges()) {
      commit = commitVersion(installed, true);
      await scan();
      diff = git(["diff", "-U0", `${o.baseSha}..${commit}`], wt);
      ladder = await runLadder(rungsFor(diff));
      oldVersionNote = await proveNewTest();
      if (!ladder.passed) {
        git(["reset", "-q", "--hard", kept.commit], wt);
        ({ commit, ladder } = kept);
        oldVersionNote = kept.note;
      }
    } else {
      restoreWorktree(git, wt);
    }
    // Credit the session whose commit is on the branch, not one whose work was dropped.
    tirionSession = readTirionSession(git, wt, o.baseSha, commit) ?? tirionSession;
  }

  let pullRequest: number | null = null;
  let detail = ladder.passed
    ? `ladder passed through coverage on ${branch}; ${versionNoteText}`
    : `refused at ${ladder.stoppedAt}: ${ladder.results.at(-1)?.detail}; ${versionNoteText}`;

  if (mode === "local") {
    detail += "; the gate has not judged this branch because it was not pushed (local mode)";
  }

  if (ladder.passed && mode === "pr") {
    if (!o.openPr) {
      detail = `pull request not created: no GitHub owner and repository were configured; ${versionNoteText}`;
      return resultWith({ commit, stoppedAt: "gate", ladder: ladder.results, detail });
    }
    const gh = o.ghBin ?? systemBin("gh");
    try {
      git(["push", "-q", "origin", `${branch}:${branch}`], wt);
    } catch (e) {
      // Never forced: a rejected push means someone else changed the branch, and a person decides.
      const reason = e instanceof Error ? e.message : String(e);
      return resultWith({ commit, stoppedAt: "gate", ladder: ladder.results, detail: `could not push branch ${branch}: ${reason}; ${versionNoteText}` });
    }

    const existing = await exec(gh, ["api", `repos/${o.openPr.owner}/${o.openPr.repo}/pulls?head=${o.openPr.owner}:${branch}&state=all`], { cwd: wt, timeoutMs: 2 * 60_000 });
    if (existing.spawnError || existing.code !== 0) {
      const reason = existing.spawnError ?? existing.stderr.trim().split("\n").slice(-2).join(" ");
      detail = `pull request lookup failed: ${reason || `gh exited ${existing.code}`}; ${versionNoteText}`;
      return resultWith({ commit, stoppedAt: "gate", ladder: ladder.results, detail });
    }
    let pullRequestVerb = "opened";
    pullRequest = pullRequestNumber(existing.stdout);
    if (pullRequest) {
      pullRequestVerb = "reused";
      detail += `; reused pull request ${pullRequest}`;
    } else {
      const title = `Upgrade ${pkg.name} to ${finalVersion} (${f.id}${triedNote})`;
      const pr = await exec(gh, ["api", `repos/${o.openPr.owner}/${o.openPr.repo}/pulls`, "-f", `title=${title}`, "-f", `head=${branch}`, "-f", "base=main", "-f", `body=Lucubra upgrade for ${f.id}. Ladder: ${ladder.results.map((r) => `${r.rung} ${r.pass ? "pass" : "fail"}`).join(", ")}. The SonarQube gate runs on this pull request.`, "--jq", ".number"], { cwd: wt, timeoutMs: 2 * 60_000 });
      if (pr.spawnError || pr.code !== 0) {
        const reason = pr.spawnError ?? pr.stderr.trim().split("\n").slice(-2).join(" ");
        detail = `pull request not created: ${reason || `gh exited ${pr.code}`}; ${versionNoteText}`;
        return resultWith({ commit, stoppedAt: "gate", ladder: ladder.results, detail });
      }
      pullRequest = pullRequestNumber(pr.stdout);
      if (!pullRequest) {
        detail = `pull request not created: gh returned no pull request number; ${versionNoteText}`;
        return resultWith({ commit, stoppedAt: "gate", ladder: ladder.results, detail });
      }
      detail += `; opened pull request ${pullRequest}`;
    }
    if (!o.sonar?.projectKey) {
      detail = `refused at gate: sonar.projectKey is missing, so the gate could not judge pull request ${pullRequest}; ${versionNoteText}`;
      return resultWith({ commit, stoppedAt: "gate", ladder: ladder.results, pullRequest, detail });
    }
    const gate = await waitForPullRequestGate({
      projectKey: o.sonar.projectKey,
      pullRequest,
      ...(o.sonar.token ? { token: o.sonar.token } : {}),
      ...(o.gateFetch ? { fetchText: o.gateFetch } : {}),
      ...(o.sleep ? { sleep: o.sleep } : {}),
    });
    ladder = { ...ladder, results: [...ladder.results, gate], passed: gate.pass, stoppedAt: gate.pass ? null : "gate" };
    detail = gate.pass
      ? `ladder passed through coverage on ${branch}; ${versionNoteText}; ${gate.detail}`
      : `refused at gate: ${gate.detail}; ${versionNoteText}`;
    if (pullRequest) detail += `; ${pullRequestVerb} pull request ${pullRequest}`;
  }

  if (correctionNote) detail += `; ${correctionNote}`;
  if (oldVersionNote) detail += `; ${oldVersionNote}`;
  if (followUpFailure) detail += `; ${followUpFailure}`;
  if (tirionFailure) detail += `; ${tirionFailure}`;
  return resultWith({ commit, passed: ladder.passed, stoppedAt: ladder.stoppedAt, ladder: ladder.results, pullRequest, detail, version: finalVersion });
}

function versionNote(version: string, tried: readonly string[], packageName: string): string {
  const triedNote = tried.length > 1 ? `; tried ${tried.join(", ")}` : "";
  return `installed ${packageName}@${version}${triedNote}`;
}
