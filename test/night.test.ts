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

const REPO = new URL("..", import.meta.url).pathname;
const TARGET = join(REPO, "target-app");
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
    writeFileSync(args[args.indexOf("--matches-file") + 1]!, JSON.stringify({ "GHSA-c2qf-rxjj-qqgw": ["src/routes.ts:32:47:32:83"], "GHSA-35jh-r3h4-6jhm": [], "GHSA-29mw-wpgm-hmr9": [], "GHSA-r5fr-rjxr-66jc": [] }));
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
    expect(byId["GHSA-35jh-r3h4-6jhm"]).toMatchObject({ decision: "not_affected", justification: "vulnerable_code_not_in_execute_path" });
    expect(byId["GHSA-r5fr-rjxr-66jc"]!.decision).toBe("not_affected");
    expect(byId["GHSA-29mw-wpgm-hmr9"]!.decision).toBe("not_affected");
    expect(byId["GHSA-xvch-5gv4-984h"]).toMatchObject({ decision: "not_affected", justification: "component_not_present", path: "fastpath" });
    expect(verifyLog(root, [d.publicKey]).ok).toBe(true);
    const vex = JSON.parse(readFileSync(join(root, "vex/lucubra.openvex.json"), "utf8"));
    expect(vex.statements).toHaveLength(5);
    expect(vex.statements.find((s: { status: string }) => s.status === "affected").action_statement).toMatch(/Upgrade semver to 7\.5\.2/);
    expect(existsSync(join(root, "report/2026-12-22.md"))).toBe(true);
    expect(reportMarkdown(res.summary!)).toContain("| GHSA-c2qf-rxjj-qqgw (CVE-2022-25883) | semver@7.5.1 | Affected, fix needed |");
  }, 180_000);

  it("upgrades the affected package on a branch and refuses it when the branch cannot be rescanned", async () => {
    const root = scratch();
    const clock = { t: Date.parse("2026-12-22T19:30:00Z") };
    const d = deps(root, clock, { fix: "local" });
    const res = await runCycle(d, { date: "2026-12-22", cycle: 0, log: new RunLog(root, "2026-12-22", d.now) });
    const fx = res.summary!.fixes;
    expect(fx).toHaveLength(1);
    expect(fx[0]).toMatchObject({ findingId: "GHSA-c2qf-rxjj-qqgw", branch: `lc/GHSA-c2qf-rxjj-qqgw/${res.baseSha.slice(0, 7)}`, passed: false, stoppedAt: "repro" });
    expect(fx[0]!.ladder[0]).toMatchObject({ rung: "diff_policy", pass: true });
    const pj = JSON.parse(execFileSync("git", ["show", `${fx[0]!.branch}:target-app/package.json`], { cwd: root, encoding: "utf8" }));
    expect(pj.dependencies.semver).toBe("7.5.2");
    const kinds = new EvidenceLog(root).leaves().map((l) => JSON.parse(Buffer.from(l.envelope.payload, "base64").toString("utf8")).predicate);
    expect(kinds.filter((p) => p.kind === "fix")).toMatchObject([{ decision: "refused", statementId: expect.stringMatching(/^lc-stmt:GHSA-c2qf-rxjj-qqgw:/) }]);
    expect(verifyLog(root, [d.publicKey]).ok).toBe(true);

    // With a scanner that shows the advisory gone, a later attempt passes through coverage.
    const root2 = scratch();
    const scanned = deps(root2, clock, { fix: "local", scanBranch: async () => (await scoutFromFile(OSV)()).findings.filter((f) => f.finding.id !== "GHSA-c2qf-rxjj-qqgw") });
    const ok = await runCycle(scanned, { date: "2026-12-22", cycle: 0, log: new RunLog(root2, "2026-12-22", scanned.now) });
    expect(ok.summary!.fixes[0], JSON.stringify(ok.summary!.fixes[0]!.ladder)).toMatchObject({ passed: true, stoppedAt: null });
    expect(ok.summary!.fixes[0]!.ladder.map((r) => r.rung)).toEqual(["diff_policy", "repro", "suite", "coverage"]);
  }, 240_000);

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
    expect(second.summary?.findings).toHaveLength(5);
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
    expect(leaves).toBe(5);

    // The app starts calling template() from a route: the next night flips the answer and writes a withdrawal.
    const routes = join(root, "target-app/src/routes.ts");
    writeFileSync(routes, readFileSync(routes, "utf8").replace('"GET /health": () => ({ status: 200, body: { ok: true } }),', '"GET /health": () => ({ status: 200, body: { ok: true } }),\n  "GET /greet": (q) => ({ status: 200, body: { text: _.template(q.tpl ?? "hi")({}) } }),'));
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "call template"], { cwd: root });
    const flipExec: Exec = async (cmd, args, opts) => {
      if (cmd.endsWith("jelly")) {
        writeFileSync(args[args.indexOf("--matches-file") + 1]!, JSON.stringify({ "GHSA-c2qf-rxjj-qqgw": ["x"], "GHSA-35jh-r3h4-6jhm": ["src/routes.ts:21"], "GHSA-29mw-wpgm-hmr9": [], "GHSA-r5fr-rjxr-66jc": ["src/routes.ts:21"] }));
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
    // Every advisory gets a statement for the new commit; the two template advisories changed answer,
    // so each also gets a withdrawal of yesterday's statement: 5 + 5 + 2.
    const payloads = new EvidenceLog(root).leaves().map((l) => JSON.parse(Buffer.from(l.envelope.payload, "base64").toString("utf8")));
    expect(payloads).toHaveLength(12);
    const withdrawals = payloads.filter((p) => p.predicate.kind === "withdrawal");
    expect(withdrawals.map((w) => w.predicate.finding.id).sort()).toEqual(["GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc"]);
    expect(withdrawals[0].predicate.supersedes).toMatch(/^lc-stmt:GHSA-/);
    const runLog = readFileSync(join(root, "runs/2026-12-22.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
    expect(runLog.filter((e) => e === "cycle.end")).toHaveLength(2);
  }, 240_000);
});
