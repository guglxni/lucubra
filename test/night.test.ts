import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { verifyLog } from "../src/audit/verify.ts";
import { EvidenceLog } from "../src/audit/log.ts";
import { runCycle, runNight, RunLog, scoutFromFile, type NightConfig, type NightDeps } from "../src/night.ts";
import { reportMarkdown } from "../src/report/morning.ts";
import { defaultExec, type Exec } from "../src/util/exec.ts";
import { seededApp } from "./helpers/seeded-app.ts";

const REPO = new URL("..", import.meta.url).pathname;
const TARGET = seededApp();
const OSV = join(REPO, "test/fixtures/osv/target-app-seeded.json");
const hasTarget = existsSync(join(TARGET, "node_modules", "semver"));

const config: NightConfig = {
  repoUrl: "https://github.com/guglxni/lucubra",
  product: "pkg:github/guglxni/lucubra",
  author: "Lucubra <lucubra@users.noreply.github.com>",
  target: { dir: "target-app", entry: "src/server.ts", routesModule: "src/routes.ts", routesExport: "routes", scanDirs: ["src"] },
  vexFile: "vex/lucubra.openvex.json",
  budgetUsd: 2,
};

/** A scratch repo with the seeded target app, committed so the night has a commit to name. */
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "lc-night-"));
  cpSync(join(TARGET, "src"), join(root, "target-app", "src"), { recursive: true });
  cpSync(join(TARGET, "test"), join(root, "target-app", "test"), { recursive: true });
  for (const f of ["package.json", "package-lock.json"]) cpSync(join(TARGET, f), join(root, "target-app", f));
  symlinkSync(join(TARGET, "node_modules"), join(root, "target-app", "node_modules"));
  cpSync(join(REPO, "prompts"), join(root, "prompts"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "node_modules\n.omega\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "seed"], { cwd: root });
  return root;
}

/** Jelly answers from a fixed matches file; vexctl and Grype look uninstalled; Vitest runs for real. */
const exec: Exec = async (cmd, args, opts) => {
  if (cmd.endsWith("jelly")) {
    writeFileSync(args[args.indexOf("--matches-file") + 1]!, JSON.stringify({ "GHSA-c2qf-rxjj-qqgw": ["src/routes.ts:32:47:32:83"], "GHSA-rfgr-cjwv-66j6": ["src/routes.ts:32:47:32:83"], "GHSA-35jh-r3h4-6jhm": [], "GHSA-29mw-wpgm-hmr9": [], "GHSA-r5fr-rjxr-66jc": [], "GHSA-xxjr-mmjv-4gpg": [] }));
    return { code: 0, stdout: "", stderr: "" };
  }
  if (cmd === "vexctl" || cmd === "grype") return { code: null, stdout: "", stderr: "", spawnError: "ENOENT" };
  if (cmd === "npm" && args[0] === "install") {
    // Stand-in for the registry: bump the pinned version in package.json only.
    const [name, version] = args[1]!.split("@") as [string, string];
    const pj = join(opts!.cwd!, "package.json");
    const doc = JSON.parse(readFileSync(pj, "utf8"));
    doc.dependencies[name] = version;
    writeFileSync(pj, JSON.stringify(doc, null, 2) + "\n");
    if (!existsSync(join(opts!.cwd!, "node_modules"))) symlinkSync(join(TARGET, "node_modules"), join(opts!.cwd!, "node_modules"));
    return { code: 0, stdout: "", stderr: "" };
  }
  return defaultExec(cmd, args, opts);
};

function deps(root: string, clock: { t: number }, over: Partial<NightDeps> = {}): NightDeps {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    root, config, privateKey, publicKey,
    now: () => new Date(clock.t),
    scout: scoutFromFile(OSV),
    kev: async () => new Map(),
    epss: async () => new Map(),
    tirion: "off",
    fix: "off",
    exec,
    ...over,
  };
}

describe.skipIf(!hasTarget)("lucubra night on the seeded target app", () => {
  it("gets the seeded ground truth, signs it and publishes a VEX feed", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    const d = deps(root, clock);
    const res = await runCycle(d, { date: "2026-12-22", cycle: 0, log: new RunLog(root, "2026-12-22", d.now) });
    expect(res.assess?.status).toBe("succeeded");
    const byId = Object.fromEntries(res.summary!.findings.map((f) => [f.id, f]));
    expect(byId["GHSA-c2qf-rxjj-qqgw"]!.decision).toBe("affected");
    expect(byId["GHSA-rfgr-cjwv-66j6"]!.decision).toBe("affected");
    expect(byId["GHSA-35jh-r3h4-6jhm"]).toMatchObject({ decision: "not_affected", justification: "vulnerable_code_not_in_execute_path" });
    expect(byId["GHSA-r5fr-rjxr-66jc"]!.decision).toBe("not_affected");
    expect(byId["GHSA-29mw-wpgm-hmr9"]!.decision).toBe("not_affected");
    expect(byId["GHSA-xxjr-mmjv-4gpg"]).toMatchObject({ decision: "not_affected", justification: "vulnerable_code_not_in_execute_path" });
    expect(byId["GHSA-xvch-5gv4-984h"]).toMatchObject({ decision: "not_affected", justification: "component_not_present", path: "fastpath" });
    expect(verifyLog(root, [d.publicKey]).ok).toBe(true);
    const vex = JSON.parse(readFileSync(join(root, "vex/lucubra.openvex.json"), "utf8"));
    expect(vex.statements).toHaveLength(7);
    expect(vex.statements.find((s: { status: string }) => s.status === "affected").action_statement).toMatch(/Upgrade semver to 7\.5\.2/);
    expect(existsSync(join(root, "report/2026-12-22.md"))).toBe(true);
    expect(res.summary!.sonarTaint).toMatchObject({ ran: false, verdicts: [] });
    expect(res.summary!.sonarTaint.detail).toMatch(/not configured/);
    expect(res.summary!.beliefs.ok).toBe(true);
    expect(existsSync(join(root, ".omega", "beliefs.json"))).toBe(true);
    expect(reportMarkdown(res.summary!)).toContain("- **SonarQube taint:** SonarQube taint is not configured");
    expect(reportMarkdown(res.summary!)).toContain("- **Belief index:** rebuilt .omega/beliefs.json from the signed log");
    expect(reportMarkdown(res.summary!)).toContain("| GHSA-c2qf-rxjj-qqgw (CVE-2022-25883) | semver@7.5.1 | Affected, fix needed |");
  }, 180_000);

  it("upgrades the affected package on a branch and refuses it when the branch cannot be rescanned", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    const d = deps(root, clock, { fix: "local" });
    const res = await runCycle(d, { date: "2026-12-22", cycle: 0, log: new RunLog(root, "2026-12-22", d.now) });
    const fx = res.summary!.fixes;
    expect(fx.map((x) => x.findingId).sort()).toEqual(["GHSA-c2qf-rxjj-qqgw", "GHSA-rfgr-cjwv-66j6"]);
    const first = fx.find((x) => x.findingId === "GHSA-c2qf-rxjj-qqgw")!;
    expect(first).toMatchObject({ findingId: "GHSA-c2qf-rxjj-qqgw", branch: `lc/GHSA-c2qf-rxjj-qqgw/${res.baseSha.slice(0, 7)}`, passed: false, stoppedAt: "repro" });
    expect(first.ladder[0]).toMatchObject({ rung: "diff_policy", pass: true });
    const pj = JSON.parse(execFileSync("git", ["show", `${first.branch}:target-app/package.json`], { cwd: root, encoding: "utf8" }));
    expect(pj.dependencies.semver).toBe("7.5.2");
    const kinds = new EvidenceLog(root).leaves().map((l) => JSON.parse(Buffer.from(l.envelope.payload, "base64").toString("utf8")).predicate);
    const fixPredicates = kinds.filter((p) => p.kind === "fix");
    expect(fixPredicates).toHaveLength(2);
    expect(fixPredicates.find((p) => p.statementId.startsWith("lc-stmt:GHSA-c2qf-rxjj-qqgw:"))).toMatchObject({ decision: "refused" });
    expect(verifyLog(root, [d.publicKey]).ok).toBe(true);

    // With a scanner that shows the advisory gone, a later attempt passes through coverage.
    const root2 = scratch();
    const scanned = deps(root2, clock, { fix: "local", scanBranch: async () => (await scoutFromFile(OSV)()).findings.filter((f) => f.finding.id !== "GHSA-c2qf-rxjj-qqgw") });
    const ok = await runCycle(scanned, { date: "2026-12-22", cycle: 0, log: new RunLog(root2, "2026-12-22", scanned.now) });
    const passed = ok.summary!.fixes.find((x) => x.findingId === "GHSA-c2qf-rxjj-qqgw")!;
    expect(passed, JSON.stringify(passed.ladder)).toMatchObject({ passed: true, stoppedAt: null });
    expect(passed.ladder.map((r) => r.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
  }, 240_000);

  it("queues a pull request with a green gate for a person, and merges nothing itself", async () => {
    const root = scratch();
    const origin = mkdtempSync(join(tmpdir(), "lc-origin-"));
    execFileSync("git", ["init", "-q", "--bare", origin]);
    execFileSync("git", ["remote", "add", "origin", origin], { cwd: root });
    const gh: string[][] = [];
    const withGh: Exec = async (cmd, args, opts) => {
      if (cmd !== "gh") return exec(cmd, args, opts);
      gh.push(args);
      return { code: 0, stdout: args.includes("-f") ? "7" : "[]", stderr: "" };
    };
    const d = deps(root, { t: Date.parse("2026-12-22T19:30:00Z") }, {
      fix: "pr", exec: withGh, bins: { gh: "gh" }, github: { owner: "guglxni", repo: "lucubra" },
      config: { ...config, sonar: { projectKey: "k" } }, offline: true, sleep: async () => undefined,
      sonarFetch: async () => JSON.stringify({ projectStatus: { status: "OK" } }),
      scanBranch: async () => (await scoutFromFile(OSV)()).findings.filter((f) => f.finding.id !== "GHSA-c2qf-rxjj-qqgw"),
    });
    const s = (await runCycle(d, { date: "2026-12-22", cycle: 0, log: new RunLog(root, "2026-12-22", d.now) })).summary!;
    const fix = s.fixes.find((x) => x.findingId === "GHSA-c2qf-rxjj-qqgw")!;
    expect(fix, JSON.stringify(fix)).toMatchObject({ passed: true, pullRequest: 7 });
    expect(s.mergeRequests).toMatchObject([{ findingId: "GHSA-c2qf-rxjj-qqgw", pullRequest: 7, headSha: fix.commit, version: fix.version }]);
    expect(gh.flat()).not.toContain("merge");
  }, 240_000);

  it("commits upgrades without the operator's signing key, and still reports when an upgrade breaks", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    for (const [k, v] of [["commit.gpgsign", "true"], ["gpg.format", "ssh"], ["user.signingkey", "/nonexistent/key.pub"]] as const) {
      execFileSync("git", ["config", k, v], { cwd: root });
    }
    const d = deps(root, clock, { fix: "local" });
    const res = await runCycle(d, { date: "2026-12-22", cycle: 0, log: new RunLog(root, "2026-12-22", d.now) });
    expect(res.assess?.status).toBe("succeeded");
    expect(res.summary!.fixes.every((x) => x.commit !== null)).toBe(true);

    const root2 = scratch();
    const noNpm: Exec = async (cmd, args, opts) => { if (cmd === "npm") throw new Error("disk full at /Users/me"); return exec(cmd, args, opts); };
    const broken = deps(root2, clock, { fix: "local", exec: noNpm });
    const out = await runCycle(broken, { date: "2026-12-22", cycle: 0, log: new RunLog(root2, "2026-12-22", broken.now) });
    expect(out.assess?.status).toBe("succeeded");
    expect(out.summary!.fixes.map((x) => x.passed)).toEqual([false, false]);
    expect(existsSync(join(root2, "report/2026-12-22.md"))).toBe(true);
    expect(readFileSync(join(root2, "report/2026-12-22.md"), "utf8")).not.toContain("/Users/me");
    expect(readFileSync(join(root2, "runs/2026-12-22.jsonl"), "utf8")).toContain("fix.failed");
    expect(verifyLog(root2, [broken.publicKey]).ok).toBe(true);
  }, 240_000);

  it("answers one advisory separately for a shipped and a dev-only version of the same package", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    const both = async () => {
      const { findings, skipped } = await scoutFromFile(OSV)();
      const dev = findings.find((f) => f.finding.id === "GHSA-xvch-5gv4-984h")!;
      const shipped = { ...dev, dependencyGroups: [], finding: { ...dev.finding, package: { ...dev.finding.package!, version: "0.0.8" } } };
      return { findings: [shipped, dev], skipped };
    };
    const d = deps(root, clock, { scout: both });
    const res = await runCycle(d, { date: "2026-12-22", cycle: 0, log: new RunLog(root, "2026-12-22", d.now) });
    const rows = res.summary!.findings;
    expect(rows).toHaveLength(2);
    // The shipped version must go through the checks, never borrow the dev-only answer.
    expect(rows.find((r) => r.version === "0.0.8")).toMatchObject({ path: "assess" });
    expect(rows.find((r) => r.version === "0.0.8")!.oracles.map((o) => o.oracle)).toEqual(["jelly", "probe", "refuter"]);
    expect(rows.find((r) => r.version !== "0.0.8")).toMatchObject({ path: "fastpath", decision: "not_affected" });
    expect(new Set(rows.map((r) => r.statementId)).size).toBe(2);
    expect(JSON.parse(readFileSync(join(root, "vex/lucubra.openvex.json"), "utf8")).statements).toHaveLength(2);
    expect(verifyLog(root, [d.publicKey]).ok).toBe(true);
    // A second cycle on the same commit adds nothing: each version finds its own earlier answer.
    await runCycle(d, { date: "2026-12-23", cycle: 0, log: new RunLog(root, "2026-12-23", d.now) });
    expect(new EvidenceLog(root).leaves()).toHaveLength(2);
  }, 180_000);

  it("retries a failed step as a new attempt instead of replaying the failure", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    let calls = 0;
    const flaky = async () => { calls++; if (calls === 1) throw new Error("osv.dev timed out"); return scoutFromFile(OSV)(); };
    const d = deps(root, clock, { scout: flaky });
    const log = new RunLog(root, "2026-12-22", d.now);
    const first = await runCycle(d, { date: "2026-12-22", cycle: 0, log });
    expect(first.plan.status).toBe("failed");
    const second = await runCycle(d, { date: "2026-12-22", cycle: 0, log });
    expect(second.plan.status).toBe("succeeded");
    expect(second.plan.epochId).toMatch(/:a1$/);
    expect(second.summary?.findings).toHaveLength(7);
  }, 180_000);

  it("cycles for the night, replays when nothing changed, and records the change when the code changes", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    const d = deps(root, clock);
    let sleeps = 0;
    const res = await runNight(d, { date: "2026-12-22", hours: 1, intervalMin: 30, sleep: async (ms) => { sleeps++; clock.t += ms; } });
    expect(res.cycles.map((c) => c.cycle)).toEqual([0, 1]);
    expect(sleeps).toBe(1);
    expect(res.cycles[1]!.assess!.steps.every((s) => s.replayed)).toBe(true);
    const leaves = new EvidenceLog(root).leaves().length;
    expect(leaves).toBe(7);

    // The app starts calling template() from a route: the next night flips the answer and writes a withdrawal.
    const routes = join(root, "target-app/src/routes.ts");
    writeFileSync(routes, readFileSync(routes, "utf8").replace('"GET /health": () => ({ status: 200, body: { ok: true } }),', '"GET /health": () => ({ status: 200, body: { ok: true } }),\n  "GET /greet": (q) => ({ status: 200, body: { text: _.template(q.tpl ?? "hi")({}) } }),'));
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "call template"], { cwd: root });
    const flipExec: Exec = async (cmd, args, opts) => {
      if (cmd.endsWith("jelly")) {
        writeFileSync(args[args.indexOf("--matches-file") + 1]!, JSON.stringify({ "GHSA-c2qf-rxjj-qqgw": ["x"], "GHSA-rfgr-cjwv-66j6": ["x"], "GHSA-35jh-r3h4-6jhm": ["src/routes.ts:21"], "GHSA-29mw-wpgm-hmr9": [], "GHSA-r5fr-rjxr-66jc": ["src/routes.ts:21"], "GHSA-xxjr-mmjv-4gpg": [] }));
        return { code: 0, stdout: "", stderr: "" };
      }
      return exec(cmd, args, opts);
    };
    clock.t = Date.parse("2026-12-23T19:30:00Z");
    const next = await runNight({ ...d, exec: flipExec }, { date: "2026-12-23", hours: 0, intervalMin: 30 });
    const s = next.cycles[0]!.summary!;
    expect(s.findings.find((f) => f.id === "GHSA-35jh-r3h4-6jhm")!.decision).toBe("affected");
    const v = verifyLog(root, [d.publicKey]);
    expect(v.ok).toBe(true);
    // Every advisory gets a statement for the new commit; all four lodash advisories changed answer,
    // because a caller-supplied template can call any lodash function through `_`,
    // so each also gets a withdrawal of yesterday's statement: 7 + 7 + 4.
    const payloads = new EvidenceLog(root).leaves().map((l) => JSON.parse(Buffer.from(l.envelope.payload, "base64").toString("utf8")));
    expect(payloads).toHaveLength(18);
    const withdrawals = payloads.filter((p) => p.predicate.kind === "withdrawal");
    expect(withdrawals.map((w) => w.predicate.finding.id).sort()).toEqual(["GHSA-29mw-wpgm-hmr9", "GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc", "GHSA-xxjr-mmjv-4gpg"]);
    expect(withdrawals[0].predicate.supersedes).toMatch(/^lc-stmt:GHSA-/);
    const runLog = readFileSync(join(root, "runs/2026-12-22.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
    expect(runLog.filter((e) => e === "cycle.end")).toHaveLength(2);
  }, 240_000);
});
