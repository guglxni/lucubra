import { afterEach, describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { runCycle, scoutFromFile, RunLog, type NightConfig, type NightDeps } from "../src/night.ts";
import { listInbox, openInbox } from "../src/approve/inbox.ts";
import { EvidenceLog } from "../src/audit/log.ts";
import { verifyLog } from "../src/audit/verify.ts";
import { reportMarkdown } from "../src/report/morning.ts";
import type { Exec } from "../src/util/exec.ts";
import { seededApp } from "./helpers/seeded-app.ts";

const REPO = new URL("..", import.meta.url).pathname;
const TARGET = seededApp();
const OSV = join(REPO, "test/fixtures/osv/target-app-seeded.json");
const DATE = "2026-12-22";
const DEBATED = ["GHSA-35jh-r3h4-6jhm", "GHSA-29mw-wpgm-hmr9", "GHSA-r5fr-rjxr-66jc", "GHSA-xxjr-mmjv-4gpg"];
const roots: string[] = [];
const prompts: string[] = [];

const config: NightConfig = {
  repoUrl: "https://github.com/guglxni/lucubra",
  product: "pkg:github/guglxni/lucubra",
  author: "Lucubra <lucubra@users.noreply.github.com>",
  target: { dir: "target-app", entry: "src/server.ts", routesModule: "src/routes.ts", routesExport: "routes", scanDirs: ["src"] },
  vexFile: "vex/lucubra.openvex.json",
  budgetUsd: 10,
};

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "lc-night-omega-"));
  roots.push(root);
  for (const d of ["src", "test"]) cpSync(join(TARGET, d), join(root, "target-app", d), { recursive: true });
  for (const f of ["package.json", "package-lock.json"]) cpSync(join(TARGET, f), join(root, "target-app", f));
  symlinkSync(join(TARGET, "node_modules"), join(root, "target-app", "node_modules"));
  writeFileSync(join(root, ".gitignore"), "node_modules\n.omega\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  commit(root, "seed");
  return root;
}

function commit(root: string, message: string): void {
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message], { cwd: root });
}

type Say = (advisory: string, member: string, round: number) => "holds" | "broken";

/** Jelly from fixed matches, Tirion from `say`; the probe runs for real. */
function fakeExec(say: Say, calls: string[], dieAt?: number): Exec {
  return async (cmd, args, opts) => {
    if (cmd.endsWith("jelly")) {
      const hits = { "GHSA-c2qf-rxjj-qqgw": ["src/routes.ts:32"], "GHSA-rfgr-cjwv-66j6": ["src/routes.ts:32"] };
      writeFileSync(args[args.indexOf("--matches-file") + 1]!, JSON.stringify({ ...Object.fromEntries(DEBATED.map((id) => [id, []])), ...hits }));
      return { code: 0, stdout: "", stderr: "" };
    }
    if (cmd === "vexctl" || cmd === "grype") return { code: null, stdout: "", stderr: "", spawnError: "ENOENT" };
    if (args.includes("--output-last-message")) {
      const file = args[args.indexOf("-p") + 1]!.replace(/^@/, "");
      const [, member, round] = /-(defender|challenger)-r(\d)\.md$/.exec(file)!;
      const id = DEBATED.find((x) => file.includes(x))!;
      if (dieAt !== undefined && calls.length >= dieAt) return new Promise(() => { /* the plug is out */ });
      calls.push(`${id}:${member}:${round}`);
      prompts.push(readFileSync(file, "utf8"));
      const position = say(id, member!, Number(round));
      const body = { position, reason: `${member} on ${id}`, evidence: ["target-app/src/routes.ts:7"], withdrawn_because: null, other_findings: [] };
      writeFileSync(args[args.indexOf("--output-last-message") + 1]!, `${JSON.stringify(body)}\nFinal answer: ${position.toUpperCase()}`);
      return { code: 0, stdout: JSON.stringify({ schema_version: 1, outcome: { status: "succeeded" }, exit_code: 0, session_id: "s1", usage: { usd: 0.1 } }), stderr: "" };
    }
    const { defaultExec } = await import("../src/util/exec.ts");
    return defaultExec(cmd, args, opts);
  };
}

const keys = generateKeyPairSync("ed25519");
function deps(root: string, exec: Exec, over: Partial<NightDeps> = {}): NightDeps {
  return {
    root, config, ...keys, exec,
    now: () => new Date("2026-12-22T19:30:00Z"),
    scout: scoutFromFile(OSV), kev: async () => new Map(), epss: async () => new Map(),
    tirion: "on", tirionReady: async () => ({ ready: true, detail: "signed in" }), fix: "off",
    ...over,
  };
}
const cycle = (d: NightDeps, n = 0, date = DATE) => runCycle(d, { date, cycle: n, log: new RunLog(d.root, date, d.now) });
const predicates = (root: string) => new EvidenceLog(root).leaves().map((l) => JSON.parse(Buffer.from(l.envelope.payload, "base64").toString("utf8")).predicate);
const holds: Say = () => "holds";

afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

describe.skipIf(!existsSync(join(TARGET, "node_modules", "semver")))("the night with debates, lessons, merges and fixed answers", () => {
  it("debates every claim that could be cleared, and gives a split to a person", async () => {
    const root = scratch();
    const calls: string[] = [];
    const say: Say = (id, member) => (id === DEBATED[0] && member === "challenger") || id === DEBATED[1] ? "broken" : "holds";
    const d = deps(root, fakeExec(say, calls));
    const s = (await cycle(d)).summary!;
    const row = (id: string) => s.findings.find((f) => f.id === id)!;
    expect(row(DEBATED[0]!)).toMatchObject({ decision: "under_investigation", debate: { outcome: "contested", rounds: 2 } });
    expect(row(DEBATED[0]!).reason).toMatch(/Challenger says the claim is broken: .*Defender says the claim holds: /);
    expect(row(DEBATED[1]!)).toMatchObject({ decision: "affected", debate: { outcome: "refuted" } });
    expect(row(DEBATED[2]!)).toMatchObject({ decision: "not_affected", debate: { outcome: "upheld" } });
    expect(row("GHSA-c2qf-rxjj-qqgw").debate).toBeUndefined();
    expect(calls).toHaveLength(4 + 2 + 2 + 2);
    expect(s.budget.spentUsd).toBeCloseTo(1.0);
    expect(existsSync(join(root, row(DEBATED[0]!).debate!.transcript))).toBe(true);
    expect(verifyLog(root, [d.publicKey]).ok).toBe(true);
    // Two lessons, and the report names the claim a person must settle.
    expect(s.lessons).toMatchObject({ refreshed: 0, live: 0, note: null });
    expect(s.lessons!.learned).toHaveLength(2);
    expect(reportMarkdown(s)).toContain(`Settle ${DEBATED[0]}`);

    // The same commit in the same night is not debated again.
    const again = await cycle(d, 1);
    expect(again.assess!.steps.every((x) => x.replayed)).toBe(true);
    expect(calls).toHaveLength(10);

    // The next night asks again and never leans on last night's answers.
    const next = (await cycle({ ...d, now: () => new Date("2026-12-23T19:30:00Z") }, 0, "2026-12-23")).summary!;
    expect(calls).toHaveLength(20);
    expect(next.lessons).toMatchObject({ learned: [], refreshed: 2 });
    // The lessons reached the second night's prompts.
    expect(s.lessons!.learned.every((text) => prompts.some((prompt) => prompt.includes(text)))).toBe(true);
  }, 120_000);

  it("pays once for an answer when the night dies in the middle of a debate", async () => {
    const root = scratch();
    const before: string[] = [];
    const saved = () => existsSync(join(root, ".omega", "debates")) ? readdirSync(join(root, ".omega", "debates"), { recursive: true }).map(String).filter((f) => /-r\d\.json$/.test(f)).length : 0;
    void cycle(deps(root, fakeExec(holds, before, 3))).catch(() => undefined);
    for (let i = 0; i < 400 && saved() < 3; i++) await new Promise((r) => setTimeout(r, 50));
    expect(saved()).toBe(3);
    // A second process on the same folder. Omega sees a live pid here, so use a new root state copied from disk.
    const root2 = `${root}-restarted`;
    roots.push(root2);
    cpSync(root, root2, { recursive: true, verbatimSymlinks: true, filter: (p) => !p.includes("journal.sqlite") });
    const after: string[] = [];
    const s = (await cycle(deps(root2, fakeExec(holds, after)))).summary!;
    expect(after).toHaveLength(5);
    expect(after.filter((c) => before.includes(c))).toEqual([]);
    expect(s.budget.spentUsd).toBeCloseTo(0.8);
  }, 120_000);

  it("does not start a debate it cannot finish, and says so", async () => {
    const root = scratch();
    const calls: string[] = [];
    const s = (await cycle(deps(root, fakeExec(holds, calls), { config: { ...config, budgetUsd: 1 } }))).summary!;
    expect(calls).toEqual([]);
    expect(s.tirion).toContain("4 not debated, over tonight's budget");
  }, 120_000);

  it("closes an affected answer as fixed after the merge, once", async () => {
    const root = scratch();
    const d = deps(root, fakeExec(holds, []), { tirion: "off" });
    await cycle(d);
    for (const f of ["package.json", "package-lock.json"]) {
      const p = join(root, "target-app", f);
      writeFileSync(p, readFileSync(p, "utf8").replaceAll("7.5.1", "7.5.2"));
    }
    commit(root, "upgrade semver");
    const clean: NightDeps = { ...d, now: () => new Date("2026-12-23T19:30:00Z"), scout: async () => { const r = await scoutFromFile(OSV)(); return { ...r, findings: r.findings.filter((f) => f.finding.package?.name !== "semver") }; } };
    const s = (await cycle(clean, 0, "2026-12-23")).summary!;
    expect(s.fixed!.map((f) => [f.id, f.from, f.to]).sort()).toEqual([["GHSA-c2qf-rxjj-qqgw", "7.5.1", "7.5.2"], ["GHSA-rfgr-cjwv-66j6", "7.5.1", "7.5.2"]]);
    expect(verifyLog(root, [d.publicKey])).toMatchObject({ ok: true, failures: [] });
    const vex = JSON.parse(readFileSync(join(root, "vex/lucubra.openvex.json"), "utf8"));
    expect(vex.statements.filter((x: { status: string }) => x.status === "fixed")).toHaveLength(2);
    expect(reportMarkdown(s)).toContain("## Fixed since the last answer");
    const count = () => predicates(root).filter((p) => p.decision === "fixed").length;
    expect(count()).toBe(2);
    await cycle({ ...clean, now: () => new Date("2026-12-23T20:30:00Z") }, 1, "2026-12-23b");
    expect(count()).toBe(2);
  }, 120_000);

  it("queues a green pull request for a person and drops it from the report once decided", async () => {
    const root = scratch();
    const d = deps(root, fakeExec(holds, []), { tirion: "off" });
    const inbox = openInbox(root);
    const { queueMerge, rejectMerge } = await import("../src/approve/inbox.ts");
    const request = await queueMerge(inbox, { owner: "guglxni", repo: "lucubra", pullRequest: 7, headSha: "a".repeat(40), findingId: "GHSA-c2qf-rxjj-qqgw", package: "semver", version: "7.5.2", gate: "OK", nightId: `night:${DATE}` }, d.now());
    const s = (await cycle(d)).summary!;
    expect(s.mergeRequests).toMatchObject([{ id: request.id, pullRequest: 7 }]);
    expect(reportMarkdown(s)).toContain(`approvals approve ${request.id}`);
    // The night only reads the inbox; nothing it does decides a request.
    expect((await listInbox(inbox))[0]!.status).toBe("pending");
    await rejectMerge(inbox, request.id, "not now");
    expect((await cycle(d, 1)).summary!.mergeRequests).toBeUndefined();
  }, 120_000);
});
