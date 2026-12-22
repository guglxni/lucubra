import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Finding } from "../src/contracts.ts";
import { defaultGit, upgradeFix, type UpgradeOptions } from "../src/fixer/upgrade.ts";
import type { ScoutFinding } from "../src/scout/osv.ts";
import type { TirionFix, TirionFixOptions } from "../src/tirion/fixer.ts";
import type { GateFetch } from "../src/verify/gate.ts";
import type { VitestRunner } from "../src/verify/tests.ts";
import type { Exec, ExecResult } from "../src/util/exec.ts";

const ID = "GHSA-old";
const PASS_REPORT = JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, success: true, testResults: [] });

function finding(fixedVersion: string): Finding {
  return {
    source: "osv",
    id: ID,
    aliases: [],
    severity: "HIGH",
    package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
    fixedVersion,
    vulnerableSymbols: [],
    kev: false,
    epss: null,
  };
}

function scout(id: string, name: string, version: string, fixedVersion: string | null): ScoutFinding {
  return {
    finding: {
      source: "osv",
      id,
      aliases: [],
      severity: "HIGH",
      package: { ecosystem: "npm", name, version },
      fixedVersion,
      vulnerableSymbols: [],
      kev: false,
      epss: null,
    },
    dependencyGroups: [],
    sourcePath: "package-lock.json",
    cweIds: [],
    summary: "",
  };
}

interface Harness {
  root: string;
  wt: string;
  baseSha: string;
  state: {
    head: string;
    commits: { sha: string; subject: string }[];
    installs: string[];
    scans: number;
    gitCalls: string[][];
  };
  options: UpgradeOptions;
}

/** Injected exec, git and scanner over a scratch worktree; no network, no real git. */
function harness(o: { fixedVersion: string; installed?: string; prior?: string[]; scan: (version: string) => ScoutFinding[] }): Harness {
  const root = mkdtempSync(join(tmpdir(), "lc-upgrade-"));
  const baseSha = "a".repeat(40);
  const wt = join(root, "wt", `${ID}-${baseSha.slice(0, 7)}`);
  const wtTarget = join(wt, "target-app");
  mkdirSync(wtTarget, { recursive: true });
  writeFileSync(
    join(wtTarget, "package.json"),
    JSON.stringify({ name: "app", version: "1.0.0", dependencies: { lodash: o.installed ?? "4.17.20" } }, null, 2) + "\n",
  );

  const commits = (o.prior ?? []).map((v, i) => ({
    sha: (i + 1).toString(16).padStart(40, "0"),
    subject: `Upgrade lodash to ${v} for ${ID}`,
  }));
  const state = {
    head: commits.length ? commits[commits.length - 1]!.sha : baseSha,
    commits: [...commits],
    installs: [] as string[],
    scans: 0,
    gitCalls: [] as string[][],
    nextCommit: commits.length,
  };

  const git = (args: string[], _cwd: string): string => {
    state.gitCalls.push(args);
    if (args[0] === "rev-parse") return state.head;
    if (args[0] === "diff") return "";
    if (args[0] === "log") return state.commits.map((c) => c.subject).reverse().join("\n");
    if (args[0] === "rev-list") return String(state.commits.length);
    if (args[0] === "add") return "";
    if (args.includes("commit")) {
      const subject = args[args.indexOf("-m") + 1]!;
      state.nextCommit++;
      const sha = state.nextCommit.toString(16).padStart(40, "0");
      state.commits.push({ sha, subject });
      state.head = sha;
      return "";
    }
    return "";
  };

  const exec: Exec = async (cmd, args, opts) => {
    if (cmd !== "npm" || args[0] !== "install") return { code: 0, stdout: "", stderr: "" };
    const spec = args[1]!;
    const version = spec.slice(spec.lastIndexOf("@") + 1);
    state.installs.push(version);
    const pj = join(opts!.cwd!, "package.json");
    const doc = JSON.parse(readFileSync(pj, "utf8"));
    doc.dependencies.lodash = version;
    writeFileSync(pj, JSON.stringify(doc, null, 2) + "\n");
    return { code: 0, stdout: "", stderr: "" };
  };

  const scanBranch = async (dir: string): Promise<ScoutFinding[]> => {
    state.scans++;
    const doc = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return o.scan(doc.dependencies.lodash as string);
  };

  const options: UpgradeOptions = {
    root,
    targetDir: join(root, "target-app"),
    baseSha,
    finding: finding(o.fixedVersion),
    before: [ID],
    scanBranch,
    exec,
    git,
    vitest: async () => PASS_REPORT,
  };
  return { root, wt, baseSha, state, options };
}

type ExecOpts = Parameters<Exec>[2];

interface RealState {
  tirionCalls: TirionFixOptions[];
  ghCreates: number;
  ghLookups: number;
  npmCi: { cwd: string; args: string[] }[];
  oldVersionRuns: { cwd: string; files: string[]; version: string }[];
  oldReport: string;
  existingPr: boolean;
}

function gitCmd(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A real git repository and worktree; only npm, gh and vitest are faked. */
function realHarness(over: {
  tirion?: TirionFix;
  scan?: (version: string) => ScoutFinding[];
  vitest?: VitestRunner;
  mode?: "local" | "pr";
  openPr?: { owner: string; repo: string } | null;
  sonar?: { projectKey: string; token?: string };
  gateFetch?: GateFetch;
  sleep?: (ms: number) => Promise<void>;
  mayRunTirion?: () => boolean;
  withRemote?: boolean;
  execHook?: (cmd: string, args: string[], opts: ExecOpts, state: RealState) => Promise<ExecResult | null>;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "lc-real-upgrade-"));
  const targetDir = join(root, "target-app");
  mkdirSync(join(targetDir, "test"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  writeFileSync(
    join(targetDir, "package.json"),
    JSON.stringify({ name: "app", version: "1.0.0", dependencies: { lodash: "4.17.20" } }, null, 2) + "\n",
  );
  writeFileSync(
    join(targetDir, "package-lock.json"),
    JSON.stringify({ name: "app", version: "1.0.0", lockfileVersion: 3, packages: { "": { dependencies: { lodash: "4.17.20" } } } }, null, 2) + "\n",
  );
  writeFileSync(join(targetDir, "test", "existing.test.ts"), 'import { expect, it } from "vitest";\nit("base", () => { expect(1).toBe(1); });\n');
  writeFileSync(join(targetDir, "index.ts"), "export const answer = 42;\n");
  gitCmd(root, ["init", "-q"]);
  gitCmd(root, ["add", "-A"]);
  gitCmd(root, ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-qm", "base"]);
  const baseSha = gitCmd(root, ["rev-parse", "HEAD"]);
  if (over.withRemote) {
    const remote = join(root, "remote.git");
    gitCmd(root, ["init", "-q", "--bare", remote]);
    gitCmd(root, ["remote", "add", "origin", remote]);
  }
  const state: RealState = {
    tirionCalls: [],
    ghCreates: 0,
    ghLookups: 0,
    npmCi: [],
    oldVersionRuns: [],
    oldReport: PASS_REPORT,
    existingPr: false,
  };
  const exec: Exec = async (cmd, args, opts) => {
    if (over.execHook) {
      const hooked = await over.execHook(cmd, args, opts, state);
      if (hooked) return hooked;
    }
    if (cmd === "npm" && args[0] === "ci") {
      state.npmCi.push({ cwd: opts?.cwd ?? "", args: [...args] });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (cmd === "npm" && args[0] === "install") {
      const spec = args[1] ?? "";
      if (spec.startsWith("lodash@")) {
        const version = spec.slice(spec.lastIndexOf("@") + 1);
        const file = join(opts?.cwd ?? "", "package.json");
        const doc = JSON.parse(readFileSync(file, "utf8"));
        doc.dependencies.lodash = version;
        writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
      }
      return { code: 0, stdout: "", stderr: "" };
    }
    if (cmd.endsWith("vitest")) {
      const out = args[args.indexOf("--outputFile") + 1]!;
      const files = args.slice(args.indexOf("--outputFile") + 2);
      let version = "";
      try {
        version = JSON.parse(readFileSync(join(opts?.cwd ?? "", "package.json"), "utf8")).dependencies.lodash;
      } catch {
        // The old-version check reports its own failure.
      }
      state.oldVersionRuns.push({ cwd: opts?.cwd ?? "", files, version });
      writeFileSync(out, state.oldReport);
      return { code: JSON.parse(state.oldReport).success ? 0 : 1, stdout: state.oldReport, stderr: "" };
    }
    if (cmd.endsWith("gh")) {
      if (args.includes("-f")) {
        state.ghCreates++;
        return { code: 0, stdout: "7", stderr: "" };
      }
      state.ghLookups++;
      return { code: 0, stdout: state.existingPr ? JSON.stringify([{ number: 7 }]) : "[]", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const userTirion = over.tirion;
  const tirion: TirionFix | undefined = userTirion
    ? async (opts) => {
        state.tirionCalls.push(opts);
        return userTirion(opts);
      }
    : undefined;
  const options: UpgradeOptions = {
    root,
    targetDir,
    baseSha,
    finding: finding("4.17.21"),
    before: [ID],
    scanBranch: async () => over.scan?.("4.17.21") ?? [],
    exec,
    ghBin: "gh",
    vitest: over.vitest ?? (async () => PASS_REPORT),
    ...(tirion ? { tirion } : {}),
    ...(over.openPr !== undefined ? { openPr: over.openPr } : {}),
    ...(over.mode ? { mode: over.mode } : {}),
    ...(over.sonar ? { sonar: over.sonar } : {}),
    ...(over.gateFetch ? { gateFetch: over.gateFetch } : {}),
    ...(over.sleep ? { sleep: over.sleep } : {}),
    ...(over.mayRunTirion ? { mayRunTirion: over.mayRunTirion } : {}),
  };
  const branch = `lc/${ID}/${baseSha.slice(0, 7)}`;
  return {
    root,
    targetDir,
    baseSha,
    branch,
    wt: join(root, "wt", `${ID}-${baseSha.slice(0, 7)}`),
    state,
    options,
  };
}

function writeTirionFix(opts: TirionFixOptions, version = "4.17.21", testFile?: string): void {
  const file = join(opts.targetDir, "package.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.dependencies.lodash = version;
  writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
  if (testFile) {
    writeFileSync(join(opts.targetDir, "test", testFile), 'import { expect, it } from "vitest";\nit("regression", () => { expect(true).toBe(true); });\n');
  }
}

describe("upgradeFix follow-up advisories", () => {
  it("keeps the first fixed version when the scan is clean", async () => {
    const h = harness({
      fixedVersion: "4.17.21",
      scan: (v) => (v === "4.17.21" ? [] : [scout(ID, "lodash", v, null)]),
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.21"]);
    expect(r.passed).toBe(true);
    expect(r.stoppedAt).toBeNull();
    expect(r.ladder.map((x) => x.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
    expect(r.detail).toContain("installed lodash@4.17.21");
    expect(r.detail).not.toContain("tried");
  });

  it("follows a new advisory on the same package to its fixed version", async () => {
    const h = harness({
      fixedVersion: "4.17.23",
      scan: (v) => {
        if (v === "4.17.23") return [scout("GHSA-new", "lodash", v, "4.18.1")];
        if (v === "4.18.1") return [];
        return [scout(ID, "lodash", v, null)];
      },
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.23", "4.18.1"]);
    expect(r.passed).toBe(true);
    expect(r.commit).toBe(h.state.head);
    expect(r.detail).toContain("installed lodash@4.18.1");
    expect(r.detail).toContain("tried 4.17.23, 4.18.1");
    expect(h.state.commits.map((c) => c.subject)).toEqual([
      "Upgrade lodash to 4.17.23 for GHSA-old",
      "Upgrade lodash to 4.18.1 for GHSA-old",
    ]);
    expect(h.state.gitCalls.some((a) => a[0] === "diff" && a[2] === `${h.baseSha}..${h.state.head}`)).toBe(true);
  });

  it("stops and is refused at repro when the follow-up needs a new major", async () => {
    const h = harness({
      fixedVersion: "4.17.23",
      scan: (v) => (v === "4.17.23" ? [scout("GHSA-new", "lodash", v, "5.0.0")] : [scout(ID, "lodash", v, null)]),
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.23"]);
    expect(r.passed).toBe(false);
    expect(r.stoppedAt).toBe("repro");
    expect(r.ladder.at(-1)?.detail).toMatch(/new advisories: GHSA-new/);
    expect(r.detail).toContain("installed lodash@4.17.23");
  });

  it("refuses a new advisory on another package", async () => {
    const h = harness({
      fixedVersion: "4.17.23",
      scan: (v) => (v === "4.17.23" ? [scout("GHSA-new", "minimist", "1.2.5", "1.2.6")] : [scout(ID, "lodash", v, null)]),
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.23"]);
    expect(r.passed).toBe(false);
    expect(r.stoppedAt).toBe("repro");
    expect(r.detail).toContain("installed lodash@4.17.23");
  });

  it("refuses a new advisory with no fixed version", async () => {
    const h = harness({
      fixedVersion: "4.17.23",
      scan: (v) => (v === "4.17.23" ? [scout("GHSA-new", "lodash", v, null)] : [scout(ID, "lodash", v, null)]),
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.23"]);
    expect(r.passed).toBe(false);
    expect(r.stoppedAt).toBe("repro");
  });

  it("installs at most three versions in total", async () => {
    const h = harness({
      fixedVersion: "4.17.21",
      scan: (v) => {
        if (v === "4.17.21") return [scout("GHSA-a", "lodash", v, "4.17.22")];
        if (v === "4.17.22") return [scout("GHSA-b", "lodash", v, "4.17.23")];
        if (v === "4.17.23") return [scout("GHSA-c", "lodash", v, "4.17.24")];
        return [];
      },
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.21", "4.17.22", "4.17.23"]);
    expect(r.passed).toBe(false);
    expect(r.stoppedAt).toBe("repro");
    expect(r.detail).toContain("tried 4.17.21, 4.17.22, 4.17.23");
  });

  it("restarts from the version installed in the branch's first commit", async () => {
    const h = harness({
      fixedVersion: "4.17.23",
      installed: "4.17.23",
      prior: ["4.17.23"],
      scan: (v) => (v === "4.17.23" ? [scout("GHSA-new", "lodash", v, "4.18.1")] : []),
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.18.1"]);
    expect(r.passed).toBe(true);
    expect(h.state.commits.map((c) => c.subject)).toEqual([
      "Upgrade lodash to 4.17.23 for GHSA-old",
      "Upgrade lodash to 4.18.1 for GHSA-old",
    ]);
    expect(r.detail).toContain("installed lodash@4.18.1");
    expect(r.detail).toContain("tried 4.17.23, 4.18.1");
  });

  it("stops the follow-up when a fixed version is not plain x.y.z", async () => {
    const h = harness({
      fixedVersion: "4.17.23",
      scan: (v) => (v === "4.17.23" ? [scout("GHSA-new", "lodash", v, "4.18.1-rc.1")] : [scout(ID, "lodash", v, null)]),
    });
    const r = await upgradeFix(h.options);
    expect(h.state.installs).toEqual(["4.17.23"]);
    expect(r.passed).toBe(false);
    expect(r.stoppedAt).toBe("repro");
  });
});

const FAIL_REPORT = JSON.stringify({ numTotalTests: 1, numPassedTests: 0, numFailedTests: 1, success: false, testResults: [] });

function show(h: { root: string }, rev: string, path: string): string {
  return gitCmd(h.root, ["show", `${rev}:${path}`]);
}

describe("upgradeFix with real git and a Tirion author", { timeout: 30_000 }, () => {
  it("keeps porcelain columns and lists a new folder file by file", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-git-status-"));
    writeFileSync(join(root, "a.txt"), "one\n");
    gitCmd(root, ["init", "-q"]);
    gitCmd(root, ["add", "-A"]);
    gitCmd(root, ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-qm", "base"]);
    writeFileSync(join(root, "a.txt"), "two\n");
    mkdirSync(join(root, "new"), { recursive: true });
    writeFileSync(join(root, "new", "b.txt"), "new\n");
    const out = defaultGit(["status", "--porcelain", "--untracked-files=all"], root);
    expect(out.split("\n")[0]).toBe(" M a.txt");
    expect(out).toContain("?? new/b.txt");
  });

  it("runs the Tirion happy path and proves its new test fails on the old version", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        return { ok: true, changed: ["test/regression.test.ts"], why: "fixed", sessionId: "s-happy" };
      },
    });
    h.state.oldReport = FAIL_REPORT;
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: true, stoppedAt: null, author: "tirion", tirionSession: "s-happy", tirionRuns: 1 });
    expect(r.ladder.map((x) => x.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
    expect(r.detail).toContain("the gate has not judged this branch because it was not pushed");
    expect(r.detail).toContain("the new test fails on the old version");
    expect(h.state.oldVersionRuns[0]?.version).toBe("4.17.20");
    expect(h.state.oldVersionRuns[0]?.files).toContain("test/regression.test.ts");
    // First the worktree, so Tirion can read the old package; then the scratch copy for the old-version check.
    expect(h.state.npmCi[0]?.cwd).toBe(join(h.wt, "target-app"));
    expect(h.state.npmCi[1]?.args).toEqual(["ci", "--ignore-scripts"]);
    expect(show(h, r.commit!, "target-app/test/regression.test.ts")).toContain("regression");
    expect(gitCmd(h.wt, ["log", "-1", "--format=%B"])).toContain("Written by Tirion, session s-happy.");
  });

  it("reports when the new test also passes on the old version", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        return { ok: true, changed: [], why: "fixed", sessionId: "s-old" };
      },
    });
    const r = await upgradeFix(h.options);
    expect(r.passed).toBe(true);
    expect(r.detail).toContain("the new test also passes on the old version, so it does not prove the fix");
  });

  it("says so when the new test never finishes on the old version", async () => {
    let clock = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const h = realHarness({
        tirion: async (opts) => {
          writeTirionFix(opts, "4.17.21", "regression.test.ts");
          return { ok: true, changed: [], why: "fixed", sessionId: "s-hang" };
        },
        execHook: async (cmd, _args, opts) => {
          if (!cmd.endsWith("vitest")) return null;
          clock += opts?.timeoutMs ?? 0;
          return { code: 143, stdout: "", stderr: "" };
        },
      });
      const r = await upgradeFix(h.options);
      expect(r).toMatchObject({ passed: true, tirionRuns: 1 });
      expect(r.detail).toContain("the new test does not finish on the old version within 90 seconds");
    } finally {
      now.mockRestore();
    }
  });

  it("sends a test that proves nothing back to Tirion once, and keeps the better one", async () => {
    let run = 0;
    const h = realHarness({
      tirion: async (opts) => {
        run++;
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        writeFileSync(join(opts.targetDir, "test", "regression.test.ts"), `// attempt ${run}\n`);
        if (run === 2) h.state.oldReport = FAIL_REPORT;
        return { ok: true, changed: [], why: "fixed", sessionId: `s-${run}` };
      },
    });
    const r = await upgradeFix(h.options);
    expect(h.state.tirionCalls[1]?.correction?.rung).toBe("old_version_test");
    expect(r).toMatchObject({ passed: true, author: "tirion", tirionSession: "s-2", tirionRuns: 2 });
    expect(r.detail).toContain("the new test fails on the old version");
    expect(show(h, r.commit!, "target-app/test/regression.test.ts")).toContain("attempt 2");
  });

  it("keeps the first change when the better test breaks the ladder", async () => {
    let run = 0;
    const h = realHarness({
      tirion: async (opts) => {
        run++;
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        writeFileSync(join(opts.targetDir, "test", "regression.test.ts"), `// attempt ${run}\n`);
        return { ok: true, changed: [], why: "fixed", sessionId: `s-${run}` };
      },
      vitest: async () => (run === 1 ? PASS_REPORT : FAIL_REPORT),
    });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: true, stoppedAt: null, tirionRuns: 2, tirionSession: "s-1" });
    expect(r.detail).toContain("does not prove the fix");
    expect(show(h, r.commit!, "target-app/test/regression.test.ts")).toContain("attempt 1");
    expect(gitCmd(h.wt, ["rev-parse", "HEAD"])).toBe(r.commit);
  });

  it("refuses a wrong package version and restores the worktree", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        writeTirionFix(opts, "4.17.20", "regression.test.ts");
        return { ok: true, changed: [], why: "wrong", sessionId: "s-wrong" };
      },
    });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: false, stoppedAt: "tirion", commit: null });
    expect(r.detail).toContain("package.json does not set lodash to exactly 4.17.21");
    expect(readFileSync(join(h.wt, "target-app", "package.json"), "utf8")).toContain('"lodash": "4.17.20"');
    expect(() => readFileSync(join(h.wt, "target-app", "test", "regression.test.ts"), "utf8")).toThrow();
  });

  it("refuses an edited existing test and restores the worktree", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        writeTirionFix(opts);
        writeFileSync(join(opts.targetDir, "test", "existing.test.ts"), "changed by tirion\n");
        return { ok: true, changed: [], why: "edited test", sessionId: "s-edit" };
      },
    });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: false, stoppedAt: "tirion", commit: null });
    expect(r.detail).toContain("existing test changed");
    expect(readFileSync(join(h.wt, "target-app", "test", "existing.test.ts"), "utf8")).toContain("base");
  });

  it("restores Tirion's partial edits before the npm fallback", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        writeFileSync(join(opts.targetDir, "partial.ts"), "half done\n");
        return { ok: false, changed: [], why: "", sessionId: "s-fail", error: "provider dropped" };
      },
    });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: true, author: "npm", tirionRuns: 1 });
    expect(r.detail).toContain("tirion could not write the fix: provider dropped");
    expect(() => show(h, r.commit!, "target-app/partial.ts")).toThrow();
    expect(gitCmd(h.wt, ["status", "--porcelain"])).toBe("");
  });

  it("cleans a killed run's edits before starting a branch with no fix commit", async () => {
    const h = realHarness();
    mkdirSync(join(h.root, "wt"), { recursive: true });
    gitCmd(h.root, ["worktree", "add", "-q", "-B", h.branch, h.wt, h.baseSha]);
    writeFileSync(join(h.wt, "target-app", "half.ts"), "left by a killed run\n");
    const r = await upgradeFix(h.options);
    expect(r.passed).toBe(true);
    expect(() => readFileSync(join(h.wt, "target-app", "half.ts"), "utf8")).toThrow();
  });

  it("lets a correction change the test Tirion added and reruns the ladder", async () => {
    let calls = 0;
    const h = realHarness({
      tirion: async (opts) => {
        calls++;
        if (opts.correction) {
          writeFileSync(join(opts.targetDir, "test", "regression.test.ts"), 'import { expect, it } from "vitest";\nit("fixed", () => { expect(true).toBe(true); });\n');
          return { ok: true, changed: [], why: "corrected", sessionId: "s-correct" };
        }
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        return { ok: true, changed: [], why: "first", sessionId: "s-first" };
      },
      vitest: (() => {
        let run = 0;
        return async () => (++run === 1 ? FAIL_REPORT : PASS_REPORT);
      })(),
    });
    const r = await upgradeFix(h.options);
    expect(calls).toBe(2);
    expect(r).toMatchObject({ passed: true, author: "tirion", tirionSession: "s-correct", tirionRuns: 2 });
    expect(r.ladder.map((x) => x.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
    expect(gitCmd(h.wt, ["rev-list", "--count", `${h.baseSha}..HEAD`])).toBe("2");
  });

  it("keeps the first commit and ladder when a correction changes nothing", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        if (!opts.correction) writeTirionFix(opts, "4.17.21", "regression.test.ts");
        return { ok: true, changed: [], why: "no change", sessionId: "s-noop" };
      },
      vitest: async () => FAIL_REPORT,
    });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: false, stoppedAt: "suite", tirionRuns: 2 });
    expect(r.detail).toContain("the correction changed nothing; kept the first commit and the first ladder result");
    expect(gitCmd(h.wt, ["rev-list", "--count", `${h.baseSha}..HEAD`])).toBe("1");
  });

  it("keeps the first commit when the budget refuses a second Tirion run", async () => {
    let checks = 0;
    const h = realHarness({
      mayRunTirion: () => ++checks === 1,
      tirion: async (opts) => {
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        return { ok: true, changed: [], why: "first", sessionId: "s-budget" };
      },
      vitest: async () => FAIL_REPORT,
    });
    const r = await upgradeFix(h.options);
    expect(checks).toBe(2);
    expect(r).toMatchObject({ passed: false, stoppedAt: "suite", tirionRuns: 1 });
    expect(r.detail).toContain("the correction did not run; kept the first commit and the first ladder result");
    expect(gitCmd(h.wt, ["rev-list", "--count", `${h.baseSha}..HEAD`])).toBe("1");
  });

  it("does not call Tirion again on restart and recovers its author and session", async () => {
    const h = realHarness({
      tirion: async (opts) => {
        writeTirionFix(opts, "4.17.21", "regression.test.ts");
        return { ok: true, changed: [], why: "first", sessionId: "s-restart" };
      },
    });
    const first = await upgradeFix(h.options);
    expect(first.author).toBe("tirion");
    const calls = h.state.tirionCalls.length;
    const second = await upgradeFix(h.options);
    expect(h.state.tirionCalls.length).toBe(calls);
    expect(second).toMatchObject({ passed: true, author: "tirion", tirionSession: "s-restart", tirionRuns: 0 });
  });

  it("passes a green gate, fails a red gate, and times out without an answer", async () => {
    const green = realHarness({
      withRemote: true,
      openPr: { owner: "o", repo: "r" },
      sonar: { projectKey: "p" },
      gateFetch: async () => JSON.stringify({ projectStatus: { status: "OK" } }),
      sleep: async () => {},
    });
    const ok = await upgradeFix(green.options);
    expect(ok).toMatchObject({ passed: true, stoppedAt: null, pullRequest: 7 });
    expect(ok.ladder.at(-1)).toMatchObject({ rung: "gate", pass: true });
    expect(green.state.ghCreates).toBe(1);

    const red = realHarness({
      withRemote: true,
      openPr: { owner: "o", repo: "r" },
      sonar: { projectKey: "p" },
      gateFetch: async () => JSON.stringify({ projectStatus: { status: "ERROR" } }),
      sleep: async () => {},
    });
    const bad = await upgradeFix(red.options);
    expect(bad).toMatchObject({ passed: false, stoppedAt: "gate", pullRequest: 7 });
    expect(bad.detail).toContain("quality gate ERROR");

    const waiting = realHarness({
      withRemote: true,
      openPr: { owner: "o", repo: "r" },
      sonar: { projectKey: "p" },
      gateFetch: async () => JSON.stringify({ projectStatus: { status: "NONE" } }),
      sleep: async () => {},
    });
    const timeout = await upgradeFix(waiting.options);
    expect(timeout).toMatchObject({ passed: false, stoppedAt: "gate", pullRequest: 7 });
    expect(timeout.detail).toContain("no SonarQube answer within 10 minutes");
  });

  it("fails closed when the pull request cannot be created, with no gate rung", async () => {
    const h = realHarness({
      withRemote: true,
      openPr: { owner: "o", repo: "r" },
      sonar: { projectKey: "p" },
      sleep: async () => {},
      execHook: async (cmd, args) => cmd.endsWith("gh") && args.includes("-f")
        ? { code: 1, stdout: "", stderr: "gh is down" }
        : null,
    });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: false, stoppedAt: "gate", pullRequest: null });
    expect(r.detail).toContain("pull request not created: gh is down");
    expect(r.ladder.map((x) => x.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
  });

  it("does not record a gate rung when SonarQube is not configured", async () => {
    const h = realHarness({ withRemote: true, openPr: { owner: "o", repo: "r" } });
    const r = await upgradeFix(h.options);
    expect(r).toMatchObject({ passed: false, stoppedAt: "gate", pullRequest: 7 });
    expect(r.detail).toContain("sonar.projectKey is missing");
    expect(r.ladder.map((x) => x.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
  });

  it("reuses the pull request for the branch on a restart", async () => {
    const h = realHarness({
      withRemote: true,
      openPr: { owner: "o", repo: "r" },
      sonar: { projectKey: "p" },
      gateFetch: async () => JSON.stringify({ projectStatus: { status: "OK" } }),
      sleep: async () => {},
    });
    const first = await upgradeFix(h.options);
    expect(first.pullRequest).toBe(7);
    expect(h.state.ghCreates).toBe(1);
    h.state.existingPr = true;
    const second = await upgradeFix(h.options);
    expect(second.pullRequest).toBe(7);
    expect(h.state.ghCreates).toBe(1);
    expect(h.state.ghLookups).toBe(2);
  });
});
