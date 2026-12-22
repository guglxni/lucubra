import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Finding } from "../src/contracts.ts";
import { upgradeFix, type UpgradeOptions } from "../src/fixer/upgrade.ts";
import type { ScoutFinding } from "../src/scout/osv.ts";
import type { Exec } from "../src/util/exec.ts";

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