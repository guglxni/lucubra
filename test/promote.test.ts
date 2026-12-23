import { describe, expect, it } from "vitest";
import type { OracleVerdict } from "../src/contracts.ts";
import { vexContract } from "../src/vex/contract.ts";
import { promote } from "../src/vex/promote.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const now = new Date("2026-12-21T02:11:40Z");

function v(oracle: OracleVerdict["oracle"], verdict: OracleVerdict["verdict"] = "not_reachable", over: Partial<OracleVerdict> = {}): OracleVerdict {
  const kind = ({ probe: "execution", jelly: "static_analysis", depcruise: "static_analysis", sonar_taint: "static_analysis", refuter: "model_judge", tirion_refuter: "model_judge", fastpath: "static_analysis" } as const)[oracle];
  return { oracle, kind, verdict, evidenceRef: `${oracle}:evidence`, detail: `${oracle} says ${verdict}`, observedAt: "2026-12-21T01:50:00Z", baseSha: SHA.slice(0, 7), ...over };
}
const run = (verdicts: OracleVerdict[], contested?: string) => promote({ statementId: "lc-stmt:GHSA-35jh-r3h4-6jhm:a1b2c3d", findingId: "GHSA-35jh-r3h4-6jhm", baseSha: SHA, verdicts, now, ...(contested !== undefined ? { contested } : {}) });

describe("lc-vex-v1 contract", () => {
  it("is the DESIGN section 6 contract built by Omega", () => {
    expect(vexContract).toMatchObject({
      id: "lc-vex-v1",
      subjectKind: "vex_statement",
      requiredTrustTier: "strong",
      insufficientDisposition: "needs_human",
      quorum: { minDecisiveOracles: 2, minDistinctKinds: 2, minIndependentOracles: 2, requireRefutation: true },
    });
  });
});

describe("promotion (PLAN T-024 acceptance)", () => {
  it("one oracle never promotes", async () => {
    expect((await run([v("probe")])).status).toBe("under_investigation");
  });

  it("two of the same kind never promote", async () => {
    const out = await run([v("jelly"), v("sonar_taint"), v("refuter")]);
    expect(out.status).toBe("under_investigation");
  });

  it("probe + jelly + a refuter that failed to find a path promotes", async () => {
    const out = await run([v("probe"), v("jelly"), v("refuter")]);
    expect(out.status).toBe("not_affected");
    expect(out.receipt.status).toBe("passed");
    expect(out.reason).toMatch(/quorum met/);
  });

  it("probe + jelly without the refuter does not promote", async () => {
    const out = await run([v("probe"), v("jelly")]);
    expect(out.status).toBe("under_investigation");
    expect(out.reason).toMatch(/refuter/);
  });

  it("jelly + refuter is not enough without an execution verifier", async () => {
    const out = await run([v("jelly"), v("refuter"), v("sonar_taint")]);
    expect(out.status).toBe("under_investigation");
  });

  it("any reachable verdict vetoes, including the refuter's", async () => {
    expect((await run([v("probe"), v("jelly", "reachable"), v("refuter")])).status).toBe("affected");
    expect((await run([v("probe"), v("jelly"), v("refuter", "reachable")])).status).toBe("affected");
  });

  it("depcruise is below the strong tier and cannot stand in for jelly", async () => {
    expect((await run([v("probe"), v("depcruise"), v("refuter")])).status).toBe("under_investigation");
  });

  it("leaves out stale, wrong-commit, duplicate and fast-path verdicts", async () => {
    const out = await run([
      v("probe", "not_reachable", { observedAt: "2026-12-19T01:00:00Z" }),
      v("jelly", "not_reachable", { baseSha: "fffffff" }),
      v("refuter"),
      v("refuter"),
      v("fastpath"),
    ]);
    expect(out.status).toBe("under_investigation");
    expect(out.counted).toEqual(["refuter"]);
    expect(out.excluded.join("\n")).toMatch(/probe: older than 24 h/);
    expect(out.excluded.join("\n")).toMatch(/jelly: observed on fffffff/);
    expect(out.excluded.join("\n")).toMatch(/refuter: duplicate/);
    expect(out.excluded.join("\n")).toMatch(/fastpath/);
  });

  it("an unknown verdict counts as no evidence, not a pass", async () => {
    expect((await run([v("probe", "unknown"), v("jelly"), v("refuter")])).status).toBe("under_investigation");
  });

  it("keeps a contested not_affected claim under investigation", async () => {
    const out = await run([v("probe"), v("jelly"), v("refuter")], "the two Tirion debaters disagree");
    expect(out.status).toBe("under_investigation");
    expect(out.reason).toBe("the two Tirion debaters disagree");
  });

  it("never lets contested soften an affected decision", async () => {
    const out = await run([v("probe"), v("jelly", "reachable"), v("refuter")], "the two Tirion debaters disagree");
    expect(out.status).toBe("affected");
  });

  it("is deterministic for the same input", async () => {
    const a = await run([v("probe"), v("jelly"), v("refuter")]);
    const b = await run([v("probe"), v("jelly"), v("refuter")]);
    expect(JSON.stringify(a.receipt)).toBe(JSON.stringify(b.receipt));
  });
});
