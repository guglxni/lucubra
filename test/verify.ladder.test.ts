import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changedLineCoverage, coverageRung, parseLcov } from "../src/verify/coverage.ts";
import { checkDiffPolicy, diffPolicyRung, parseUnifiedDiff } from "../src/verify/diff.ts";
import { defaultGateFetch, gateFromResponse, gateRung, gateUrl, mergeArgs } from "../src/verify/gate.ts";
import { runLadder } from "../src/verify/ladder.ts";
import { mutationRung, mutationScore, StrykerReport } from "../src/verify/mutation.ts";
import { reproRung, suiteRung, upgradeReproRung, type VitestRunner } from "../src/verify/tests.ts";

const fx = (n: string) => readFileSync(new URL(`./fixtures/verify/${n}`, import.meta.url), "utf8");
const fixDiff = fx("fix.diff");

const diffOf = (path: string, added: string[], removed: string[] = [], newPath: string | null = path) =>
  [
    `diff --git a/${path} b/${newPath ?? path}`,
    `--- a/${path}`,
    `+++ ${newPath === null ? "/dev/null" : "b/" + newPath}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((l) => "-" + l),
    ...added.map((l) => "+" + l),
  ].join("\n");

describe("rung 1: diff policy", () => {
  it("parses line numbers from -U0 hunks", () => {
    const [src, test] = parseUnifiedDiff(fixDiff);
    expect(src!.newPath).toBe("src/render.ts");
    expect(src!.added.map((l) => l.line)).toEqual([10, 11, 12]);
    expect(src!.removed.map((l) => l.line)).toEqual([10]);
    expect(test!.added.map((l) => l.line)).toEqual([6, 7, 8]);
  });

  it("passes a small fix that adds a test", () => {
    const r = diffPolicyRung(fixDiff);
    expect(r).toMatchObject({ rung: "diff_policy", pass: true });
    expect(r.artifactSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ["a focused test", diffOf("test/a.test.ts", ['it.only("x", () => {})']), /focused/],
    ["a skipped test", diffOf("test/a.test.ts", ['xit("x", () => {})']), /skipped/],
    ["eval", diffOf("src/a.ts", ["eval(input)"]), /eval/],
    ["Reflect", diffOf("src/a.ts", ["Reflect.set(o, k, v)"]), /Reflect/],
    ["a deleted test file", diffOf("test/a.test.ts", [], ['it("x", () => {})'], null), /test file deleted/],
    ["a removed test", diffOf("test/a.test.ts", ["// gone"], ['it("x", () => {})']), /test\(s\) removed/],
    ["a fail-closed path", diffOf("src/auth/session.ts", ["return true;"]), /fail-closed/],
    ["a workflow edit", diffOf(".github/workflows/ci.yml", ["run: echo"]), /fail-closed/],
  ])("rejects %s", (_name, diff, re) => {
    const r = diffPolicyRung(diff);
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(re);
  });

  it("rejects a diff over the size cap", () => {
    const lines = Array.from({ length: 201 }, (_, i) => `const v${i} = ${i};`);
    expect(checkDiffPolicy(parseUnifiedDiff(diffOf("src/big.ts", lines)))).toEqual(["diff has 201 changed lines, cap is 200"]);
  });
});

describe("rung 2 and 3: probe and suite", () => {
  const report = (failed: number, total = 3) =>
    JSON.stringify({ numTotalTests: total, numPassedTests: total - failed, numFailedTests: failed, success: failed === 0, testResults: [] });
  const runner = (byDir: Record<string, string>): VitestRunner => async (cwd) => byDir[cwd]!;

  it("passes when the probe fails on base and passes on the branch", async () => {
    const r = await reproRung("base", "branch", ["probes/p.test.ts"], runner({ base: report(1, 1), branch: report(0, 1) }));
    expect(r).toMatchObject({ rung: "repro", pass: true });
  });

  it("fails when the probe already passes on base", async () => {
    const r = await reproRung("base", "branch", ["probes/p.test.ts"], runner({ base: report(0, 1), branch: report(0, 1) }));
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/does not fail on the base/);
  });

  it("upgrade variant needs the advisory gone and nothing new", () => {
    expect(upgradeReproRung("GHSA-a", ["GHSA-a", "GHSA-b"], ["GHSA-b"]).pass).toBe(true);
    const r = upgradeReproRung("GHSA-a", ["GHSA-a"], ["GHSA-c"]);
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/new advisories: GHSA-c/);
    expect(upgradeReproRung("GHSA-a", ["GHSA-a"], ["GHSA-a"]).detail).toMatch(/still reported/);
  });

  it("suite passes only when every test passes and there is at least one", async () => {
    expect((await suiteRung("x", runner({ x: report(0) }))).pass).toBe(true);
    expect((await suiteRung("x", runner({ x: report(1) }))).detail).toBe("2/3 passed, 1 failed");
    expect((await suiteRung("x", runner({ x: report(0, 0) }))).pass).toBe(false);
  });
});

describe("rung 4: changed-line coverage", () => {
  it("passes when every instrumented added line ran", () => {
    expect(parseLcov(fx("coverage.lcov")).get("/work/target-app/src/render.ts")!.get(12)).toBe(3);
    expect(changedLineCoverage(fixDiff, fx("coverage.lcov"))).toEqual({ changed: 3, covered: 3, uncovered: [] });
    expect(coverageRung(fixDiff, fx("coverage.lcov")).pass).toBe(true);
  });

  it("fails and names the line that never ran", () => {
    const lcov = fx("coverage.lcov").replace("DA:11,4", "DA:11,0");
    const r = coverageRung(fixDiff, lcov);
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/2\/3; uncovered src\/render.ts:11/);
  });
});

describe("rung 5: mutation", () => {
  it("computes Stryker's score (timeouts detected, compile errors excluded)", () => {
    const s = mutationScore(StrykerReport.parse(JSON.parse(fx("stryker.json"))));
    expect(s).toMatchObject({ killed: 2, timeout: 1, survived: 1, noCoverage: 0 });
    expect(s.score).toBe(75);
  });

  it("passes when the score meets break and the probe kills the guard mutant", () => {
    const r = mutationRung(fx("stryker.json"), { breakAt: 70, guardMutantId: "1", probeTestIds: ["t-probe"] });
    expect(r.pass).toBe(true);
    expect(r.detail).toMatch(/survivors: src\/render.ts:11 StringLiteral/);
  });

  it("fails below break or when the guard mutant is not killed by the probe", () => {
    expect(mutationRung(fx("stryker.json"), { breakAt: 80 }).pass).toBe(false);
    const r = mutationRung(fx("stryker.json"), { breakAt: 70, guardMutantId: "2", probeTestIds: ["t-other"] });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/not killed by the probe/);
    expect(mutationRung(fx("stryker.json"), { guardMutantId: "3" }).detail).toMatch(/guard mutant 3 Survived/);
  });
});

describe("rung 8: SonarQube gate", () => {
  it("builds the project_status URL for the PR", () => {
    expect(gateUrl("guglxni_lucubra-target", 7)).toBe("https://sonarcloud.io/api/qualitygates/project_status?projectKey=guglxni_lucubra-target&pullRequest=7");
  });

  it("passes on OK and names failing conditions on ERROR", async () => {
    let seen = "";
    const ok = await gateRung("k", 7, "tok", async (url, token) => { seen = `${url} ${token}`; return '{"projectStatus":{"status":"OK"}}'; });
    expect(ok.pass).toBe(true);
    expect(seen).toMatch(/pullRequest=7 tok$/);
    const bad = gateFromResponse(JSON.stringify({ projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_coverage", actualValue: "61.0", errorThreshold: "80" }] } }));
    expect(bad).toMatchObject({ pass: false, detail: "quality gate ERROR: new_coverage=61.0 (limit 80)" });
    expect(gateFromResponse('{"projectStatus":{"status":"NONE"}}').pass).toBe(false);
  });

  it("sends no authorization header when no token is configured", async () => {
    const original = globalThis.fetch;
    let init: unknown;
    globalThis.fetch = (async (_url: string, given?: unknown) => {
      init = given;
      return { ok: true, text: async () => '{"projectStatus":{"status":"OK"}}' };
    }) as unknown as typeof fetch;
    try {
      await defaultGateFetch("https://sonarcloud.io/api/qualitygates/project_status?projectKey=k", "  ");
    } finally {
      globalThis.fetch = original;
    }
    expect(init).toEqual({});
  });

  it("pins the merge to the head commit that was checked", () => {
    expect(mergeArgs("guglxni", "lucubra-target", 7, "a".repeat(40))).toContain(`sha=${"a".repeat(40)}`);
  });
});

describe("ladder", () => {
  const ok = (rung: "diff_policy" | "suite" | "gate") => ({ name: rung, run: () => ({ rung, pass: true, detail: "ok" }) });

  it("runs every rung when all pass", async () => {
    const out = await runLadder([ok("diff_policy"), ok("suite"), ok("gate")]);
    expect(out).toMatchObject({ passed: true, stoppedAt: null });
    expect(out.results).toHaveLength(3);
  });

  it("stops at the first failure and never runs later rungs", async () => {
    let gateRan = false;
    const out = await runLadder([
      ok("diff_policy"),
      { name: "suite", run: () => ({ rung: "suite", pass: false, detail: "1 failed" }) },
      { name: "gate", run: () => { gateRan = true; return { rung: "gate", pass: true, detail: "" }; } },
    ]);
    expect(out).toMatchObject({ passed: false, stoppedAt: "suite" });
    expect(gateRan).toBe(false);
  });

  it("turns a thrown error or a mislabelled result into a failure", async () => {
    const thrown = await runLadder([{ name: "suite", run: () => { throw new Error("boom"); } }]);
    expect(thrown.results[0]).toMatchObject({ pass: false, detail: "rung error: boom" });
    const wrong = await runLadder([{ name: "suite", run: () => ({ rung: "gate", pass: true, detail: "" }) }]);
    expect(wrong.results[0]!.pass).toBe(false);
  });
});
