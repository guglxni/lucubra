/**
 * Upgrade fixer (PLAN T-042, deterministic part). For an affected finding with
 * a published fix, it bumps the one package in a git worktree on the branch
 * lc/<id>/<sha7>, commits, and runs the ladder rungs that need no account:
 * diff policy, the upgrade form of the repro rung (advisory gone, nothing new),
 * the target's own test suite, and changed-line coverage. The SonarQube gate
 * and the merge come later, once the pull request exists and the token is set.
 *
 * Nothing leaves the machine unless openPr is set: then it pushes the branch
 * and opens a pull request with `gh api`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixBranch, type Finding, type RungResult } from "../contracts.ts";
import { runLadder } from "../verify/ladder.ts";
import { diffPolicyRung, DEFAULT_POLICY } from "../verify/diff.ts";
import { coverageRung } from "../verify/coverage.ts";
import { suiteRung, upgradeReproRung, type VitestRunner } from "../verify/tests.ts";
import { VITEST_BIN } from "../probe/run.ts";
import { defaultExec, type Exec } from "../util/exec.ts";
import type { ScoutFinding } from "../scout/osv.ts";
import { systemBin } from "../util/bin.ts";

export interface UpgradeResult {
  findingId: string;
  branch: string;
  commit: string | null;
  passed: boolean;
  stoppedAt: string | null;
  ladder: RungResult[];
  pullRequest: number | null;
  detail: string;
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
}

const defaultGit = (args: string[], cwd: string, bin?: string) => execFileSync(bin ?? systemBin("git"), args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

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
export function targetVitest(exec: Exec = defaultExec): VitestRunner {
  return async (cwd) => {
    const out = join(mkdtempSync(join(tmpdir(), "lc-suite-")), "vitest.json");
    const r = await exec(VITEST_BIN, ["run", "--root", cwd, "--reporter=json", "--outputFile", out], { cwd, timeoutMs: 10 * 60_000 });
    if (!existsSync(out)) throw new Error(r.spawnError ?? `vitest wrote no report (exit ${r.code}): ${r.stderr.trim().split("\n").slice(-2).join(" ")}`);
    return readFileSync(out, "utf8");
  };
}

export async function upgradeFix(o: UpgradeOptions): Promise<UpgradeResult> {
  const f = o.finding;
  const git: Git = o.git ?? ((args: string[], cwd: string) => defaultGit(args, cwd, o.gitBin));
  const exec = o.exec ?? defaultExec;
  const branch = fixBranch(f.id, o.baseSha);
  const base = { findingId: f.id, branch, commit: null, passed: false, stoppedAt: null, ladder: [], pullRequest: null };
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
  const commitVersion = (version: string): string => {
    git(["add", "-A", rel], wt);
    // Lucubra's own commit: never signed with the operator's key, which at night may also wait for a passphrase.
    git(["-c", "user.name=Lucubra", "-c", "user.email=lucubra@users.noreply.github.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", `Upgrade ${pkg.name} to ${version} for ${f.id}`], wt);
    return git(["rev-parse", "HEAD"], wt);
  };

  let commit = git(["rev-parse", "HEAD"], wt);
  let installed: string;
  let attempts: number;
  const tried: string[] = [];
  if (commit === o.baseSha) {
    const failure = await install(f.fixedVersion);
    if (failure) return { ...base, detail: failure };
    installed = f.fixedVersion;
    attempts = 1;
    tried.push(installed);
    commit = commitVersion(installed);
  } else {
    // Restart: the branch already has one or more commits, so continue from the
    // version installed there instead of reinstalling the first fixed version.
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
    const failure = await install(highest.raw);
    if (failure) { followUpFailure = failure; break; }
    installed = highest.raw;
    attempts++;
    tried.push(installed);
    commit = commitVersion(installed);
    await scan();
  }

  const finalVersion = installed;
  const triedNote = tried.length > 1 ? `; tried ${tried.join(", ")}` : "";
  const versionNote = `installed ${pkg.name}@${finalVersion}${triedNote}`;
  const diff = git(["diff", "-U0", `${o.baseSha}..${commit}`], wt);
  const ladder = await runLadder([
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
  ]);
  let pullRequest: number | null = null;
  let detail = ladder.passed
    ? `ladder passed through coverage on ${branch}; ${versionNote}`
    : `refused at ${ladder.stoppedAt}: ${ladder.results.at(-1)?.detail}; ${versionNote}`;
  if (followUpFailure) detail += `; ${followUpFailure}`;
  if (ladder.passed && o.openPr) {
    git(["push", "-q", "origin", `${branch}:${branch}`], wt);
    const title = `Upgrade ${pkg.name} to ${finalVersion} (${f.id}${triedNote})`;
    const out = execFileSync(o.ghBin ?? systemBin("gh"), ["api", `repos/${o.openPr.owner}/${o.openPr.repo}/pulls`, "-f", `title=${title}`, "-f", `head=${branch}`, "-f", "base=main", "-f", `body=Lucubra upgrade for ${f.id}. Ladder: ${ladder.results.map((r) => `${r.rung} ${r.pass ? "pass" : "fail"}`).join(", ")}. The SonarQube gate runs on this pull request.`, "--jq", ".number"], { encoding: "utf8" }).trim();
    pullRequest = Number(out) || null;
    detail += pullRequest ? `; opened pull request ${pullRequest}` : "; pull request not created";
  }
  return { findingId: f.id, branch, commit, passed: ladder.passed, stoppedAt: ladder.stoppedAt, ladder: ladder.results, pullRequest, detail };
}
