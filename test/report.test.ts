import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { UpgradeResult } from "../src/fixer/upgrade.ts";
import type { FindingRow, NightSummary } from "../src/night.ts";
import { needsItems, changedItems, disagreementItems, reportHtml, reportMarkdown, reportText, writeReport } from "../src/report/morning.ts";
import { cleanErrorText, readShift } from "../src/report/shift.ts";
import { flippedShift, splitVote } from "./helpers/changed-night.ts";

function row(partial: Partial<FindingRow> & { id: string }): FindingRow {
  return {
    id: partial.id,
    aliases: partial.aliases ?? [],
    package: partial.package ?? "lodash",
    version: partial.version ?? "4.17.20",
    path: partial.path ?? "assess",
    decision: partial.decision ?? "not_affected",
    ...(partial.justification ? { justification: partial.justification } : {}),
    reason: partial.reason ?? "The app never calls lodash.template: jelly says no.",
    oracles: partial.oracles ?? [
      { oracle: "jelly", kind: "static_analysis", verdict: "not_reachable", detail: "no match", evidenceRef: "jelly:1" },
      { oracle: "probe", kind: "execution", verdict: "not_reachable", detail: "no call", evidenceRef: "probe:1" },
      { oracle: "refuter", kind: "static_analysis", verdict: "not_reachable", detail: "no hit", evidenceRef: "refuter:1" },
    ],
    leaf: partial.leaf === undefined ? 1 : partial.leaf,
    statementId: partial.statementId ?? `lc-stmt:${partial.id}:abcdef1`,
    rank: partial.rank ?? 1,
    reasons: partial.reasons ?? [],
    ...(partial.debate ? { debate: partial.debate } : {}),
  };
}

function fix(partial: Partial<UpgradeResult> & { findingId: string }): UpgradeResult {
  return {
    findingId: partial.findingId,
    branch: partial.branch ?? `lc/${partial.findingId}/abcdef1`,
    commit: partial.commit === undefined ? "abcdef1234567890" : partial.commit,
    passed: partial.passed ?? true,
    stoppedAt: partial.stoppedAt === undefined ? null : partial.stoppedAt,
    ladder: partial.ladder ?? (partial.passed === false ? [] : [{ rung: "gate", pass: true, detail: "quality gate passed; ready for a person to merge" }]),
    pullRequest: partial.pullRequest === undefined ? null : partial.pullRequest,
    detail: partial.detail ?? "ladder passed through coverage; installed semver@7.5.2",
    author: partial.author ?? "npm",
    tirionSession: partial.tirionSession === undefined ? null : partial.tirionSession,
    tirionRuns: partial.tirionRuns ?? 0,
  };
}

function summary(over: Partial<NightSummary> = {}): NightSummary {
  return {
    date: "2026-12-22",
    baseSha: "abcdef1234567890",
    generatedAt: "2026-12-23T05:00:00.000Z",
    findings: [],
    skipped: [],
    treeHead: { size: 7, rootHash: "b".repeat(64), timestamp: "2026-12-23T05:00:00.000Z" },
    verify: { ok: true, failures: [], warnings: [] },
    vexFile: "vex/lucubra.openvex.json",
    vexctl: { ran: true, ok: true, detail: "merged 7 statements" },
    grype: { ran: true, ok: true, detail: "no matches", matches: [], suppressed: [] },
    budget: { capUsd: 2, spentUsd: 0.12 },
    tirion: "2 claims checked",
    fixes: [],
    sonarTaint: { ran: true, detail: "queried SonarQube for 2 findings: 2 unknown", verdicts: [] },
    sonarGate: { ran: true, status: "OK", detail: "quality gate passed", openIssues: {} },
    beliefs: { path: ".omega/beliefs.json", ok: true, detail: "rebuilt .omega/beliefs.json from the signed log" },
    ...over,
  };
}

const line = (ts: string, event: string, data: Record<string, unknown> = {}) => JSON.stringify({ ts, event, ...data });
const step = (id: string, status = "succeeded", replayed = false) => ({ step: id, status, replayed });

const cleanLog = [
  line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
  line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
  line("2026-12-22T19:30:02.000Z", "epoch", { task: "lucubra-plan", status: "succeeded", steps: [step("scout"), step("enrich"), step("triage")] }),
  line("2026-12-22T19:30:03.000Z", "epoch", {
    task: "lucubra-assess",
    status: "succeeded",
    steps: ["tracer", "probe", "refute", "sonar-taint", "tirion-refute", "record", "fix", "publish"].map((id) => step(id)),
  }),
  line("2026-12-22T19:30:04.000Z", "cycle.end", { cycle: 0, assess: "succeeded", replayed: false }),
  line("2026-12-22T19:30:05.000Z", "night.end", { cycles: 1 }),
].join("\n") + "\n";

const cleanFindings = [
  row({ id: "GHSA-35jh-r3h4-6jhm", aliases: ["CVE-2021-23337"], rank: 1 }),
  row({ id: "GHSA-r5fr-rjxr-66jc", rank: 2 }),
  row({ id: "GHSA-29mw-wpgm-hmr9", rank: 3 }),
  row({ id: "GHSA-xxjr-mmjv-4gpg", rank: 4 }),
  row({ id: "GHSA-xvch-5gv4-984h", package: "minimist", version: "1.2.5", path: "fastpath", justification: "component_not_present", reason: "minimist@1.2.5 is only in the dev dependency group of package-lock.json; it is not shipped", oracles: [{ oracle: "fastpath", kind: "static_analysis", verdict: "not_reachable", detail: "dev only", evidenceRef: "fastpath:1" }], rank: 5 }),
  row({ id: "GHSA-c2qf-rxjj-qqgw", package: "semver", version: "7.5.1", decision: "affected", reason: "Upgrade semver to 7.5.2 or later.", rank: 6 }),
  row({ id: "GHSA-rfgr-cjwv-66j6", package: "semver", version: "7.5.1", decision: "affected", reason: "Upgrade semver to 7.8.6 or later.", rank: 7 }),
];

const cleanFixes = [
  fix({ findingId: "GHSA-c2qf-rxjj-qqgw", detail: "ladder passed through coverage; installed semver@7.5.2" }),
  fix({ findingId: "GHSA-rfgr-cjwv-66j6", detail: "ladder passed through coverage; installed semver@7.8.6" }),
];

describe("shift facts", () => {
  it("reads starts, cycles, replays, restarts, failed steps and failures", () => {
    const jsonl = [
      line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
      line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
      line("2026-12-22T19:30:02.000Z", "epoch", { task: "lucubra-plan", status: "failed", steps: [step("scout", "failed")] }),
      line("2026-12-22T19:30:03.000Z", "cycle.end", { cycle: 0, assess: "skipped", replayed: false }),
      line("2026-12-22T19:30:04.000Z", "night.resume", { pid: 2 }),
      line("2026-12-22T19:30:05.000Z", "cycle.start", { cycle: 1 }),
      line("2026-12-22T19:30:06.000Z", "epoch", { task: "lucubra-plan", status: "succeeded", steps: [step("scout", "succeeded", true), step("enrich", "succeeded", true), step("triage", "succeeded", true)] }),
      line("2026-12-22T19:30:07.000Z", "cycle.end", { cycle: 1, assess: "succeeded", replayed: true }),
      line("2026-12-22T19:30:08.000Z", "pull.failed", { error: "could not pull" }),
      line("2026-12-22T19:30:09.000Z", "fix.failed", { finding: "GHSA-x", error: "disk full" }),
      '{"ts":"2026-12-22T19:30:10.000Z","event":"cyc',
    ].join("\n");

    const shift = readShift(jsonl);
    expect(shift.firstStart).toBe("2026-12-22T19:30:00.000Z");
    expect(shift.lastEvent).toBe("2026-12-22T19:30:09.000Z");
    expect(shift.durationMs).toBe(9000);
    expect(shift.cyclesStarted).toBe(2);
    expect(shift.cyclesSucceeded).toBe(1);
    expect(shift.cyclesFailed).toBe(1);
    expect(shift.cyclesReplayed).toBe(1);
    expect(shift.restarts).toEqual([{ at: "2026-12-22T19:30:04.000Z", secondsSincePrevious: 1 }]);
    expect(shift.failedSteps).toEqual([{ step: "scout", count: 1, firstError: "failed with no error recorded" }]);
    expect(shift.pullFailures).toBe(1);
    expect(shift.fixFailures).toBe(1);
    expect(shift.inProgress).toBe(true);
    expect(shift.eventCount).toBe(10);
    expect(shift.cycles.map((c) => c.status)).toEqual(["failed", "replayed"]);
  });

  it("tracks answer changes after the first sighting and ignores malformed decisions", () => {
    const jsonl = [
      line("2026-12-22T19:30:00.000Z", "night.resume"),
      line("2026-12-22T19:30:01.000Z", "cycle.end", {
        cycle: 0,
        baseSha: "aaaaaaa1111111",
        assess: "succeeded",
        decisions: { "GHSA-a": "not_affected", "GHSA-b": "affected", "GHSA-gone": "not_affected", "GHSA-bad": "not_affected" },
      }),
      line("2026-12-22T19:31:01.000Z", "cycle.end", {
        cycle: 1,
        baseSha: "bbbbbbb2222222",
        assess: "succeeded",
        decisions: { "GHSA-a": "affected", "GHSA-b": "not_affected", "GHSA-new": "not_affected", "GHSA-bad": 7 },
      }),
      line("2026-12-22T19:32:01.000Z", "cycle.end", {
        cycle: 2,
        baseSha: "ccccccc3333333",
        assess: "succeeded",
        decisions: { "GHSA-a": 42 },
      }),
      line("2026-12-22T19:33:01.000Z", "cycle.end", {
        cycle: 3,
        baseSha: "ccccccc3333333",
        assess: "succeeded",
        decisions: { "GHSA-a": "affected", "GHSA-b": "affected" },
      }),
      line("2026-12-22T19:34:01.000Z", "cycle.end", { cycle: 4, baseSha: "ccccccc3333333", decisions: ["not an object"] }),
    ].join("\n");

    const shift = readShift(jsonl);
    expect(shift.changes).toEqual([
      { id: "GHSA-a", from: "not_affected", to: "affected", cycle: 1, ts: "2026-12-22T19:31:01.000Z", baseSha: "bbbbbbb2222222", codeMoved: true },
      { id: "GHSA-b", from: "affected", to: "not_affected", cycle: 1, ts: "2026-12-22T19:31:01.000Z", baseSha: "bbbbbbb2222222", codeMoved: true },
      { id: "GHSA-b", from: "not_affected", to: "affected", cycle: 3, ts: "2026-12-22T19:33:01.000Z", baseSha: "ccccccc3333333", codeMoved: false },
    ]);
  });

  it("cleans home and volume paths and caps error text", () => {
    const long = cleanErrorText(`disk full at /Users/alice/work/repo/${"x".repeat(200)}\nstack`);
    expect(long.startsWith("disk full at [path]")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(160);
    expect(cleanErrorText("could not read /Volumes/MacExt/secret/file")).toBe("could not read [path]");
    expect(cleanErrorText("could not read /home/bob/secret/file")).toBe("could not read [path]");
  });
});

describe("morning report", () => {
  it("writes a clean night as a shift handover under the word limit", () => {
    const shift = readShift(cleanLog);
    const s = summary({ findings: cleanFindings, fixes: cleanFixes });
    const md = reportMarkdown(s, shift);

    expect(md).toContain("## Headline\n\nSeven alerts came in: five were noise, two are real, and both have a tested fix waiting.");
    expect(md).toContain("## Needs you");
    expect(md).toContain("Merge branch lc/GHSA-c2qf-rxjj-qqgw/abcdef1 for GHSA-c2qf-rxjj-qqgw (semver@7.5.2, a plain npm upgrade). It passed our checks.");
    expect(md).toContain("## What went wrong\n\nA dull night, which is the goal.\n\n- Nothing broke: 1 cycle completed, no failures recorded.");
    expect(md).toContain("## What we let you sleep through");
    const sleep = md.split("## What we let you sleep through")[1]!.split("## Who did what")[0]!;
    expect(sleep.match(/^- /gm)).toHaveLength(2);
    expect(sleep).toContain("lodash 4.17.20: 4 alerts");
    expect(sleep).toContain("GHSA-35jh-r3h4-6jhm");
    expect(sleep).toContain("GHSA-xxjr-mmjv-4gpg");
    expect(sleep).toContain("minimist 1.2.5: 1 alert");
    expect(sleep).toContain("The app never calls template.");
    expect(md).toContain("3 independent checks agreed.");
    for (const role of ["Scout:", "Triage:", "Tracer:", "Prober:", "Refuter:", "Tirion:", "Fixer:", "Auditor:"]) {
      expect(md).toContain(`- ${role}`);
    }
    expect(md).toContain("## The shift");
    expect(md).toContain("On duty: 0.0 hours; cycles: 1 started, 1 succeeded, 0 failed, 0 replayed; restarts: 0;");
    expect(md).toContain("| GHSA-c2qf-rxjj-qqgw | semver@7.5.1 | Affected, fix needed |");
    expect(md).toContain("- **GHSA-c2qf-rxjj-qqgw:** Upgrade semver to 7.5.2 or later.");

    const above = md.split("## Full evidence")[0]!;
    expect(above.split(/\s+/).filter(Boolean).length).toBeLessThan(350);
  });

  it("keeps a replayed cycle number as its own timeline mark", () => {
    const jsonl = [
      line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
      line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
      line("2026-12-22T19:30:02.000Z", "cycle.end", { cycle: 0, assess: "succeeded", replayed: false }),
      line("2026-12-22T19:30:02.500Z", "night.resume", { pid: 2 }),
      line("2026-12-22T19:30:03.000Z", "cycle.start", { cycle: 0 }),
      line("2026-12-22T19:30:04.000Z", "cycle.end", { cycle: 0, assess: "succeeded", replayed: true }),
      line("2026-12-23T03:30:00.000Z", "night.end", { cycles: 2 }),
    ].join("\n");
    const shift = readShift(jsonl);

    expect(shift.cyclesStarted).toBe(2);
    expect(shift.cyclesSucceeded).toBe(2);
    expect(shift.cyclesFailed).toBe(0);
    expect(shift.cyclesReplayed).toBe(1);
    expect(shift.cycles.map((cycle) => cycle.startedAt)).toEqual([
      "2026-12-22T19:30:01.000Z",
      "2026-12-22T19:30:03.000Z",
    ]);

    const html = reportHtml(summary(), shift, "UTC");
    const timeline = html.match(/<svg viewBox="0 0 600 44"[^>]*>([\s\S]*?)<\/svg>/)?.[1] ?? "";
    expect([...timeline.matchAll(/<title>Cycle /g)]).toHaveLength(2);
    const xs = [...timeline.matchAll(/<circle cx="([0-9.]+)"/g)].map((match) => Number(match[1]));
    expect(xs).toHaveLength(2);
    expect(Math.abs(xs[1]! - xs[0]!)).toBeGreaterThanOrEqual(10);
    expect(html).toContain("2 cycles, 1 replayed");
    expect(reportMarkdown(summary(), shift, "UTC")).toContain("cycles: 2 started, 2 succeeded, 0 failed, 1 replayed;");
  });

  it("reports what a failed command said, not the command line", () => {
    const failed = (error: string) =>
      readShift(line("2026-12-22T19:30:02.000Z", "epoch", {
        task: "lucubra-assess",
        status: "failed",
        steps: [{ step: "fix", status: "failed", replayed: false, error }],
      }));
    const shift = failed(
      'Command failed: git -c user.name=Lucubra commit -q -m Upgrade\nerror: Enter passphrase for "/Users/me/.ssh/key": incorrect passphrase supplied\n\nfatal: failed to write commit object',
    );
    const md = reportMarkdown(summary({ findings: cleanFindings, fixes: cleanFixes }), shift, "UTC");
    expect(md).toContain('Failed step fix 1 time: first error: git: Enter passphrase for "[path]');
    expect(md).toContain("incorrect passphrase supplied");
    expect(md).not.toContain("/Users/me");
    expect(failed("Command failed: /usr/bin/npm ci").failedSteps[0]?.firstError).toBe("Command failed: /usr/bin/npm ci");
    expect(failed("Command failed: /usr/bin/npm ci\nno network").failedSteps[0]?.firstError).toBe("npm: no network");
  });

  it("states failed steps, restarts and fix failures without hiding them", () => {
    const jsonl = [
      line("2026-12-22T19:30:00.000Z", "night.resume", { pid: 1 }),
      line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
      line("2026-12-22T19:30:02.000Z", "epoch", {
        task: "lucubra-assess",
        status: "failed",
        steps: [
          { step: "tracer", status: "failed", replayed: false, error: "jelly died at /Users/me/app/node_modules/jelly\nstack line" },
          { step: "tracer", status: "failed", replayed: false, error: "jelly died again" },
          step("probe"),
        ],
      }),
      line("2026-12-22T19:30:03.000Z", "cycle.end", { cycle: 0, assess: "failed", replayed: false }),
      line("2026-12-22T19:31:00.000Z", "night.resume", { pid: 2 }),
      line("2026-12-22T19:31:01.000Z", "cycle.start", { cycle: 1 }),
      line("2026-12-22T19:31:02.000Z", "fix.failed", { finding: "GHSA-c2qf-rxjj-qqgw", error: "disk full at /Volumes/MacExt/secret/file" }),
    ].join("\n");
    const shift = readShift(jsonl);
    const s = summary({ findings: cleanFindings, fixes: cleanFixes });
    const md = reportMarkdown(s, shift, "UTC");
    const html = reportHtml(s, shift, "UTC");
    const text = reportText(s, shift, "2026-12-22", "UTC");

    expect(shift.failedSteps[0]).toMatchObject({ step: "tracer", count: 2 });
    expect(shift.restarts).toEqual([{ at: "2026-12-22T19:31:00.000Z", secondsSincePrevious: 57 }]);
    expect(md).toContain("Failed step tracer 2 times: first error: jelly died at [path]");
    expect(md).toContain("Restart at 7:31 PM UTC, 57s after the previous event.");
    expect(md).toContain("Fixer could not complete 1 upgrade. First error: disk full at [path]");
    expect(md).toContain("So far,");
    for (const output of [md, html, text]) {
      expect(output).not.toContain("/Users/me");
      expect(output).not.toContain("/Volumes/MacExt");
      expect(output).toContain("[path]");
    }
  });

  it("puts a refused upgrade and its reason in Needs you and What went wrong", () => {
    const s = summary({
      findings: [row({ id: "GHSA-c2qf-rxjj-qqgw", package: "semver", version: "7.5.1", decision: "affected", reason: "Upgrade semver to 7.5.2 or later.", rank: 1 })],
      fixes: [fix({ findingId: "GHSA-c2qf-rxjj-qqgw", passed: false, stoppedAt: "repro", detail: "refused at repro: advisory still present; installed semver@7.5.2" })],
    });
    const md = reportMarkdown(s, readShift(cleanLog));
    expect(md).toContain("One alert came in: one is real, with one upgrade refused.");
    expect(md).toContain("Rework GHSA-c2qf-rxjj-qqgw: refused at repro: advisory still present; installed semver@7.5.2.");
    expect(md).toContain("Refused upgrade for GHSA-c2qf-rxjj-qqgw: refused at repro: advisory still present; installed semver@7.5.2.");
  });

  it("says nothing needs a person when nothing is affected", () => {
    const findings = Array.from({ length: 7 }, (_, i) => row({ id: `GHSA-${i}`, rank: i + 1 }));
    const s = summary({ findings, tirion: "7 claims checked" });
    const md = reportMarkdown(s, readShift(cleanLog));
    expect(md).toContain("Seven alerts came in, and all seven were noise.");
    expect(md).toContain("## Needs you\n\nThe desk is clear. Finish your coffee.\n\nNothing needs you.");
    expect(md).toContain("## What went wrong\n\nA dull night, which is the goal.\n\n- Nothing broke: 1 cycle completed, no failures recorded.");
  });

  it("escapes hostile strings in every HTML section", () => {
    const hostile = `<script>alert("x")</script>`;
    const s = summary({
      findings: [row({
        id: hostile,
        aliases: [`<img src=x onerror=alert(1)>`],
        package: `<svg onload=alert(1)>`,
        reason: `<script>alert("why")</script>`,
        oracles: [{ oracle: `<b>bad</b>`, kind: "x", verdict: `"><script>alert(1)</script>`, detail: "", evidenceRef: "x" }],
      })],
      fixes: [fix({ findingId: hostile, detail: `<script>alert("fix")</script>` })],
      skipped: [`</code><script>alert("skip")</script>`],
      verify: { ok: false, failures: [`<script>alert("log")</script>`], warnings: [`<script>alert("warn")</script>`] },
      sonarTaint: { ran: false, detail: `<script>alert("sonar")</script>`, verdicts: [] },
      grype: { ran: false, ok: false, detail: `<script>alert("grype")</script>`, matches: [], suppressed: [`<script>alert("suppressed")</script>`] },
      tirion: `<script>alert("tirion")</script>`,
    });
    const shift = readShift([
      line("2026-12-22T19:30:00.000Z", "night.resume"),
      line("2026-12-22T19:30:01.000Z", "epoch", { task: "lucubra-plan", status: "failed", steps: [{ step: "scout", status: "failed", replayed: false, error: `<script>alert("step")</script>` }] }),
    ].join("\n"));
    const html = reportHtml(s, shift);
    expect(html).not.toContain(`<script>alert`);
    expect(html).not.toContain(`<img src=x`);
    expect(html).not.toContain(`<svg onload`);
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("<details>");
    expect(html).not.toContain("<details open");
  });

  it("writes md, html and a short chat text with no home paths", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-report-"));
    mkdirSync(join(root, "runs"), { recursive: true });
    const log = [
      line("2026-12-22T19:30:00.000Z", "night.resume"),
      line("2026-12-22T19:30:01.000Z", "cycle.start", { cycle: 0 }),
      line("2026-12-22T19:30:02.000Z", "fix.failed", { finding: "GHSA-c2qf-rxjj-qqgw", error: "disk full at /Users/alice/private/repo" }),
    ].join("\n");
    writeFileSync(join(root, "runs", "2026-12-22.jsonl"), log);
    const s = summary({
      findings: cleanFindings,
      fixes: [fix({ findingId: "GHSA-c2qf-rxjj-qqgw", passed: false, stoppedAt: "setup", detail: "npm install failed in /Users/alice/private/repo" })],
      skipped: ["GHSA-skip: over budget in /home/bob/repo"],
      verify: { ok: false, failures: ["missing leaf under /Volumes/MacExt/evidence"], warnings: [] },
    });
    const files = writeReport(root, s);
    expect(files).toEqual(["report/2026-12-22.md", "report/2026-12-22.html", "report/2026-12-22.txt"]);
    for (const file of files) {
      expect(existsSync(join(root, file))).toBe(true);
      const text = readFileSync(join(root, file), "utf8");
      expect(text).not.toMatch(/\/Users\/|\/home\/|\/Volumes\//);
    }
    const chat = readFileSync(join(root, "report/2026-12-22.txt"), "utf8");
    expect(chat.length).toBeLessThanOrEqual(1200);
    expect(chat).toContain("So far, seven alerts came in");
    expect(chat).toContain("Needs you:");
    expect(chat).toContain("What went wrong:");
    expect(chat).toContain("Full report: report/2026-12-22.md");
  });

  it("builds a report when there is no run log", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-report-empty-"));
    const s = summary({ findings: cleanFindings, fixes: cleanFixes });
    writeReport(root, s);
    const md = readFileSync(join(root, "report/2026-12-22.md"), "utf8");
    const html = readFileSync(join(root, "report/2026-12-22.html"), "utf8");
    expect(md).toContain("On duty, cycles and restarts: unknown (no run log)");
    expect(md).toContain("No run log was available, so crew activity is unknown.");
    expect(html).toContain("No run log was available, so there is no timeline.");
    expect(reportText(s, null, "2026-12-22").length).toBeLessThanOrEqual(1200);
  });

  it("names who wrote each fix and carries the gate answers", () => {
    const s = summary({
      fixes: [
        fix({ findingId: "GHSA-a", author: "tirion", ladder: [{ rung: "gate", pass: true, detail: "quality gate passed; ready for a person to merge" }] }),
        fix({ findingId: "GHSA-b", author: "npm", ladder: [] }),
      ],
      sonarGate: { ran: true, status: "OK", detail: "quality gate passed", openIssues: { CRITICAL: 2, MAJOR: 1 } },
    });
    const md = reportMarkdown(s, readShift(cleanLog));
    expect(md).toContain("written by Tirion");
    expect(md).toContain("quality gate passed; ready for a person to merge");
    expect(md).toContain("a plain npm upgrade");
    expect(md).toContain("SonarQube has not judged this branch; it was not pushed");
    expect(md).toContain("1 written by Tirion, 1 a plain npm upgrade");
    expect(md).toContain("main gate OK; 3 open issues");
  });

  it("shows commands as code, stays escaped, and does not call a running cycle a failure", () => {
    const running = readShift([
      JSON.stringify({ ts: "2026-12-22T19:30:00.000Z", event: "night.resume" }),
      JSON.stringify({ ts: "2026-12-22T19:30:00.000Z", event: "cycle.start", cycle: 0 }),
    ].join("\n"));
    const s = summary({ fixes: [fix({ findingId: "GHSA-a", branch: "lc/<b>/1" })] });
    const html = reportHtml(s, running, "UTC");
    const needs = html.split('<ul class="needs">')[1]!.split("</ul>")[0]!;
    expect(needs).toContain("<code>git diff ");
    expect(needs).not.toContain("`");
    expect(needs).not.toContain("<b>");
    expect(reportMarkdown(s, running)).toContain("0 replayed, 1 still running when this was written;");
  });

  it("admits when Tirion could not write a fix and npm did it instead", () => {
    const s = summary({
      fixes: [fix({ findingId: "GHSA-a", author: "npm", tirionRuns: 1, detail: "ladder passed; tirion could not write the fix: provider timed out; more" })],
    });
    const wrong = reportMarkdown(s, readShift(cleanLog)).split("## What went wrong")[1]!.split("## What we let you sleep through")[0]!;
    expect(wrong).toContain("Tirion could not write the fix for GHSA-a (provider timed out), so it is a plain npm upgrade with no new test.");
    expect(wrong).not.toContain("dull night");
  });

  it("puts red and unknown gates under What went wrong", () => {
    const s = summary({
      fixes: [fix({ findingId: "GHSA-red", author: "npm", ladder: [{ rung: "gate", pass: false, detail: "quality gate ERROR" }] })],
      sonarGate: { ran: false, status: "unknown", detail: "gate request failed", openIssues: {} },
    });
    const md = reportMarkdown(s, readShift(cleanLog));
    const wrong = md.split("## What went wrong")[1]!.split("## What we let you sleep through")[0]!;
    expect(wrong).toContain("SonarQube main gate unknown");
    expect(wrong).toContain("quality gate ERROR");
  });

  it("treats an unjudged local fix as unknown in What went wrong", () => {
    const s = summary({ fixes: [fix({ findingId: "GHSA-local", ladder: [] })] });
    const md = reportMarkdown(s, readShift(cleanLog));
    const wrong = md.split("## What went wrong")[1]!.split("## What we let you sleep through")[0]!;
    expect(wrong).toContain("SonarQube has not judged the fix for GHSA-local: never pushed.");
  });

  it("treats a missing sonarGate and author in an old summary as unknown", () => {
    const oldFix = fix({ findingId: "GHSA-old" });
    delete (oldFix as Partial<UpgradeResult>).author;
    const s = summary({ fixes: [oldFix] });
    delete (s as Partial<NightSummary>).sonarGate;
    const md = reportMarkdown(s);
    expect(md).toContain("writer unknown");
    expect(md).toContain("main gate unknown; open issue count unknown");
    expect(md).not.toContain("The log has the details.");
    expect(md).not.toContain("Still on the clock.");
    expect(md).not.toContain("Two things need you.");
  });

  it("puts a not-affected to affected change first and says when the code moved", () => {
    const shift = readShift([
      line("2026-12-22T19:40:00.000Z", "cycle.end", {
        cycle: 0,
        baseSha: "aaaaaaa1111111",
        decisions: { "GHSA-a": "affected", "GHSA-b": "not_affected" },
      }),
      line("2026-12-22T21:50:00.000Z", "cycle.end", {
        cycle: 1,
        baseSha: "bbbbbbb2222222",
        decisions: { "GHSA-a": "not_affected", "GHSA-b": "affected" },
      }),
    ].join("\n"));
    const s = summary({
      findings: [
        row({ id: "GHSA-a", package: "lodash", decision: "not_affected" }),
        row({ id: "GHSA-b", package: "minimist", decision: "affected" }),
      ],
    });
    const items = changedItems(s, shift, "UTC");
    expect(items).toEqual([
      "GHSA-b (minimist): not affected, then affected from 9:50 PM UTC, after the code moved to `bbbbbbb`.",
      "GHSA-a (lodash): affected, then not affected from 9:50 PM UTC, after the code moved to `bbbbbbb`.",
    ]);
  });

  it("does not say the code moved when the previous cycle had the same commit", () => {
    const shift = readShift([
      line("2026-12-22T19:40:00.000Z", "cycle.end", {
        cycle: 0,
        baseSha: "aaaaaaa1111111",
        decisions: { "GHSA-a": "not_affected" },
      }),
      line("2026-12-22T20:40:00.000Z", "cycle.end", {
        cycle: 1,
        baseSha: "bbbbbbb2222222",
        decisions: { "GHSA-a": "not_affected" },
      }),
      line("2026-12-22T21:50:00.000Z", "cycle.end", {
        cycle: 2,
        baseSha: "bbbbbbb2222222",
        decisions: { "GHSA-a": "affected" },
      }),
    ].join("\n"));
    const s = summary({ findings: [row({ id: "GHSA-a", package: "lodash", decision: "affected" })] });
    const item = changedItems(s, shift, "UTC")[0]!;
    expect(item).toContain("not affected, then affected from 9:50 PM UTC.");
    expect(item).not.toContain("after the code moved");
  });

  it("counts a long list of undecided alerts by package", () => {
    const undecided = (count: number) => summary({ findings: Array.from({ length: count }, (_, n) => row({ id: `GHSA-${n}`, package: n % 3 ? "qs" : "express", decision: "under_investigation" })) });
    expect(needsItems(undecided(5))).toHaveLength(5);
    expect(needsItems(undecided(6))).toEqual(["Decide 6 alerts that are still under investigation: qs (4), express (2). Each one is in the evidence table."]);
  });

  it("puts changed answers after Needs you and disagreements after What went wrong", () => {
    const finding = row({
      id: "GHSA-xxjr-mmjv-4gpg",
      package: "lodash",
      decision: "affected",
      oracles: splitVote,
    });
    const s = summary({ findings: [finding] });
    const shift = flippedShift("GHSA-xxjr-mmjv-4gpg", "dcd6640abcdef");

    const md = reportMarkdown(s, shift, "UTC");
    expect(md).toContain("## Answers that changed\n\n- GHSA-xxjr-mmjv-4gpg (lodash): not affected, then affected from 9:50 PM UTC, after the code moved to `dcd6640`.");
    expect(md).toContain("## Where the crew disagreed\n\n- GHSA-xxjr-mmjv-4gpg (lodash): Tracer, Prober and Refuter said the code cannot be reached. Tirion said it can. One objection is enough, so it counts as affected.");
    expect(md.indexOf("## Needs you")).toBeLessThan(md.indexOf("## Answers that changed"));
    expect(md.indexOf("## Answers that changed")).toBeLessThan(md.indexOf("## What went wrong"));
    expect(md.indexOf("## What went wrong")).toBeLessThan(md.indexOf("## Where the crew disagreed"));
    expect(md.indexOf("## Where the crew disagreed")).toBeLessThan(md.indexOf("## What we let you sleep through"));

    const html = reportHtml(s, shift, "UTC");
    expect(html).toContain("<h2>Answers that changed</h2>");
    expect(html).toContain("<h2>Where the crew disagreed</h2>");
    expect(html).toContain("<code>dcd6640</code>");
  });

  it("does not claim an objection won when the final answer is not affected", () => {
    const finding = row({
      id: "GHSA-x",
      decision: "not_affected",
      oracles: [
        { oracle: "jelly", kind: "static_analysis", verdict: "reachable", detail: "hit", evidenceRef: "jelly:1" },
        { oracle: "probe", kind: "execution", verdict: "not_reachable", detail: "no call", evidenceRef: "probe:1" },
      ],
    });
    const item = disagreementItems(summary({ findings: [finding] }))[0]!;
    expect(item).toContain("Tracer said it can.");
    expect(item).toContain("The final answer is not affected.");
    expect(item).not.toContain("counts as affected");
  });

  it("leaves both new headings out when nothing changed and nobody disagreed", () => {
    const s = summary({ findings: [row({ id: "GHSA-clean" })] });
    const shift = readShift(cleanLog);
    const outputs = [
      reportMarkdown(s, shift, "UTC"),
      reportHtml(s, shift, "UTC"),
      reportText(s, shift, "2026-12-22", "UTC"),
    ];
    for (const output of outputs) {
      expect(output).not.toContain("Answers that changed");
      expect(output).not.toContain("Where the crew disagreed");
    }
  });

  it("shows debates, contested claims, merge requests, fixed findings and lessons", () => {
    const debated = row({
      id: "GHSA-debate",
      package: "lodash",
      decision: "under_investigation",
      debate: {
        outcome: "contested",
        transcript: "runs/debates/GHSA-debate.md",
        rounds: 2,
        challenger: { first: "broken", last: "holds", reason: "dynamic dispatch could reach it", withdrawnBecause: null },
        defender: { first: "holds", last: "holds", reason: "the probe covered every route", withdrawnBecause: null },
      },
    });
    const agreed = row({
      id: "GHSA-agreed",
      debate: {
        outcome: "upheld",
        transcript: "runs/debates/GHSA-agreed.md",
        rounds: 1,
        challenger: { first: "holds", last: "holds", reason: "no caller", withdrawnBecause: null },
        defender: { first: "holds", last: "holds", reason: "no caller", withdrawnBecause: null },
      },
    });
    const s = summary({
      findings: [debated, agreed],
      mergeRequests: [{
        id: "lc-approval:GHSA-debate",
        pullRequest: 7,
        headSha: "abcdef1234567890",
        findingId: "GHSA-debate",
        package: "lodash",
        version: "4.17.20",
      }],
      fixed: [{ id: "GHSA-fixed", package: "semver", from: "7.5.1", to: "7.5.2", reason: "Upgraded semver to 7.5.2." }],
      lessons: {
        learned: ["Check dynamic dispatch before clearing a claim."],
        refreshed: 1,
        live: 3,
        expired: 1,
        dreamId: "dream-1",
        note: null,
      },
    });
    const shift = readShift(cleanLog);

    const md = reportMarkdown(s, shift, "UTC");
    expect(md).toContain("## Where the crew disagreed");
    expect(md).toContain("Challenger said the claim was broken: dynamic dispatch could reach it.");
    expect(md).toContain("Defender answered that the claim holds: the probe covered every route.");
    expect(md).toContain("Challenger changed their mind, from broken to holds; the claim is contested.");
    expect(md).toContain("One debate: both sides agreed from the start.");
    expect(md).toContain("Settle GHSA-debate (lodash): the claim is contested.");
    expect(md).toContain("Transcript: `runs/debates/GHSA-debate.md`.");
    expect(md).toContain("pull request #7, commit `abcdef1`.");
    expect(md).toContain("node bin/lucubra.ts approvals approve lc-approval:GHSA-debate");
    expect(md).toContain("## Fixed since the last answer");
    expect(md).toContain("GHSA-fixed (semver): 7.5.1 -> 7.5.2. Upgraded semver to 7.5.2.");
    expect(md).toContain("## Learned tonight");
    expect(md).toContain("- Check dynamic dispatch before clearing a claim.");
    expect(md).toContain("Three older lessons are still live.");

    const html = reportHtml(s, shift, "UTC");
    expect(html).toContain("<h2>Where the crew disagreed</h2>");
    expect(html).toContain("<h2>Fixed since the last answer</h2>");
    expect(html).toContain("<h2>Learned tonight</h2>");
    expect(html).toContain("<code>node bin/lucubra.ts approvals approve lc-approval:GHSA-debate</code>");

    const text = reportText(s, shift, "2026-12-22", "UTC");
    expect(text).toContain("Where the crew disagreed:");
    expect(text).toContain("Fixed since the last answer:");
    expect(text).toContain("Learned tonight:");
  });

  it("reports a claim both agents broke after the other checks cleared it", () => {
    const side = { first: "broken" as const, last: "broken" as const, reason: "the caller's input reaches it", withdrawnBecause: null };
    const s = summary({ findings: [row({ id: "GHSA-both", decision: "affected", debate: { outcome: "refuted", transcript: "t.json", rounds: 1, challenger: side, defender: side } })] });
    const items = disagreementItems(s);
    expect(items).toHaveLength(1);
    expect(items[0]).toContain("the Challenger and the Defender both called the claim broken. The caller's input reaches it.");
  });

  it("lists a pull request once when its merge is waiting for approval", () => {
    const fix = (findingId: string, pullRequest: number) => ({ findingId, branch: `lc/${findingId}/abc`, passed: true, stoppedAt: null, detail: "quality gate passed", commit: "abcdef1234567890", ladder: [], pullRequest, author: "tirion" as const });
    const s = summary({
      findings: [],
      fixes: [fix("GHSA-queued", 7), fix("GHSA-other", 8)],
      mergeRequests: [{ id: "req-7", pullRequest: 7, headSha: "abcdef1234567890", findingId: "GHSA-queued", package: "lodash", version: "4.17.21" }],
    });
    const items = needsItems(s);
    expect(items.filter((item) => item.includes("#7"))).toHaveLength(1);
    expect(items[0]).toContain("Approve merge request req-7 for GHSA-queued (lodash@4.17.21, written by Tirion)");
    expect(items.filter((item) => item.includes("Review pull request #8"))).toHaveLength(1);
  });

  it("lists a contested claim once", () => {
    const s = summary({ findings: [row({ id: "GHSA-once", decision: "under_investigation", debate: { outcome: "contested", transcript: "t.json", rounds: 2, challenger: null, defender: null } })] });
    expect(needsItems(s).filter((item) => item.includes("GHSA-once"))).toHaveLength(1);
  });

  it("escapes and clips model-written debate and lesson text", () => {
    const longReason = `${"x".repeat(500)}`;
    const s = summary({
      findings: [row({
        id: "GHSA-hostile",
        debate: {
          outcome: "refuted",
          transcript: "debates/GHSA-hostile.md",
          rounds: 2,
          challenger: { first: "broken", last: "broken", reason: `<script>alert("x")</script>`, withdrawnBecause: null },
          defender: { first: "holds", last: "broken", reason: longReason, withdrawnBecause: null },
        },
      })],
      lessons: { learned: [`<img src=x onerror=alert(1)>`], refreshed: 0, live: 0, expired: 0, dreamId: null, note: "dream failed" },
    });
    const html = reportHtml(s, readShift(cleanLog), "UTC");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Note: dream failed.");

    const item = disagreementItems(s)[0]!;
    expect(item).toContain(`${"x".repeat(397)}...`);
    expect(item).not.toContain("x".repeat(400));
  });

  it("renders a published night exactly as it was published before these fields existed", () => {
    const root = join(process.cwd(), "nights", "2026-12-23-json-server");
    const s = JSON.parse(readFileSync(join(root, "runs", "2026-12-23.summary.json"), "utf8")) as NightSummary;
    const shift = readShift(readFileSync(join(root, "runs", "2026-12-23.jsonl"), "utf8"));
    const published = readFileSync(join(root, "report", "2026-12-23.txt"), "utf8");

    expect(s.lessons).toBeUndefined();
    expect(s.fixed).toBeUndefined();
    expect(s.mergeRequests).toBeUndefined();
    expect(s.findings.every((finding) => finding.debate === undefined)).toBe(true);
    expect(reportText(s, shift, "2026-12-23")).toBe(published);
  });
});
