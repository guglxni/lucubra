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
}

const defaultGit = (args: string[], cwd: string) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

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
  const git = o.git ?? defaultGit;
  const exec = o.exec ?? defaultExec;
  const branch = fixBranch(f.id, o.baseSha);
  const base = { findingId: f.id, branch, commit: null, passed: false, stoppedAt: null, ladder: [], pullRequest: null };
  if (!f.package || !f.fixedVersion) return { ...base, detail: "no published fix to upgrade to" };
  const rel = o.targetDir.startsWith(o.root) ? o.targetDir.slice(o.root.length).replace(/^\/+/, "") : o.targetDir;
  const wt = join(o.root, "wt", `${f.id}-${o.baseSha.slice(0, 7)}`);
  mkdirSync(join(o.root, "wt"), { recursive: true });
  if (!existsSync(wt)) git(["worktree", "add", "-f", "-B", branch, wt, o.baseSha], o.root);
  const wtTarget = join(wt, rel);

  let commit = git(["rev-parse", "HEAD"], wt);
  if (commit === o.baseSha) {
    const npm = await exec("npm", ["install", `${f.package.name}@${f.fixedVersion}`, "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: wtTarget, timeoutMs: 10 * 60_000 });
    if (npm.spawnError || npm.code !== 0) return { ...base, detail: `npm install ${f.package.name}@${f.fixedVersion} failed: ${npm.spawnError ?? npm.stderr.trim().split("\n").slice(-2).join(" ")}` };
    git(["add", "-A", rel], wt);
    git(["-c", "user.name=Lucubra", "-c", "user.email=lucubra@users.noreply.github.com", "commit", "-q", "-m", `Upgrade ${f.package.name} to ${f.fixedVersion} for ${f.id}`], wt);
    commit = git(["rev-parse", "HEAD"], wt);
  }
  const diff = git(["diff", "-U0", `${o.baseSha}..${commit}`], wt);
  const ladder = await runLadder([
    { name: "diff_policy", run: () => diffPolicyRung(diff, DEFAULT_POLICY) },
    { name: "repro", run: async () => upgradeReproRung(f.id, o.before, (await o.scanBranch(wtTarget)).map((s) => s.finding.id)) },
    { name: "suite", run: () => suiteRung(wtTarget, o.vitest ?? targetVitest(exec)) },
    { name: "coverage", run: () => coverageRung(diff, "") },
  ]);
  let pullRequest: number | null = null;
  let detail = ladder.passed ? `ladder passed through coverage on ${branch}` : `refused at ${ladder.stoppedAt}: ${ladder.results.at(-1)?.detail}`;
  if (ladder.passed && o.openPr) {
    git(["push", "-q", "origin", `${branch}:${branch}`], wt);
    const out = execFileSync("gh", ["api", `repos/${o.openPr.owner}/${o.openPr.repo}/pulls`, "-f", `title=Upgrade ${f.package.name} to ${f.fixedVersion} (${f.id})`, "-f", `head=${branch}`, "-f", "base=main", "-f", `body=Lucubra upgrade for ${f.id}. Ladder: ${ladder.results.map((r) => `${r.rung} ${r.pass ? "pass" : "fail"}`).join(", ")}. The SonarQube gate runs on this pull request.`, "--jq", ".number"], { encoding: "utf8" }).trim();
    pullRequest = Number(out) || null;
    detail += pullRequest ? `; opened pull request ${pullRequest}` : "; pull request not created";
  }
  return { findingId: f.id, branch, commit, passed: ladder.passed, stoppedAt: ladder.stoppedAt, ladder: ladder.results, pullRequest, detail };
}
