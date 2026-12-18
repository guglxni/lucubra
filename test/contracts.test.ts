import { describe, expect, it } from "vitest";
import {
  ContractError,
  Finding,
  FixResult,
  IdemKey,
  OracleVerdict,
  RungResult,
  Sha256,
  TriageDecision,
  VexJustification,
  VexStatus,
  fixBranch,
  idempotencyKey,
  parseHandOff,
} from "../src/contracts.ts";
import { BASE, SHA, validFinding, validFix, validRung, validTriage, validVerdict } from "./fixtures/contracts.ts";

describe("primitives", () => {
  it("accepts a lowercase sha256 and rejects others", () => {
    expect(Sha256.safeParse(SHA).success).toBe(true);
    expect(Sha256.safeParse(SHA.toUpperCase()).success).toBe(false);
    expect(Sha256.safeParse(SHA.slice(1)).success).toBe(false);
  });

  it("accepts lc idempotency keys only", () => {
    expect(IdemKey.safeParse(`lc:GHSA-x:${BASE}`).success).toBe(true);
    expect(IdemKey.safeParse(`lc:GHSA-x:${BASE.slice(0, 7)}`).success).toBe(true);
    expect(IdemKey.safeParse(`nw:GHSA-x:${BASE}`).success).toBe(false);
    expect(IdemKey.safeParse(`lc:GHSA-x:${BASE.slice(0, 6)}`).success).toBe(false);
    expect(IdemKey.safeParse(`lc:a:b:${BASE}`).success).toBe(false);
  });
});

describe("Finding", () => {
  it("parses a valid OSV finding and fills defaults", () => {
    const f = Finding.parse(validFinding);
    expect(f.kev).toBe(false);
    expect(f.epss).toBeNull();
  });

  it("rejects a non-npm package, an EPSS above 1 and a reversed line range", () => {
    expect(Finding.safeParse({ ...validFinding, package: { ecosystem: "PyPI", name: "x", version: "1" } }).success).toBe(false);
    expect(Finding.safeParse({ ...validFinding, epss: 1.2 }).success).toBe(false);
    expect(Finding.safeParse({ ...validFinding, lines: [20, 10] }).success).toBe(false);
  });

  it("rejects a missing id", () => {
    const { id: _id, ...rest } = validFinding;
    expect(Finding.safeParse(rest).success).toBe(false);
  });
});

describe("OracleVerdict", () => {
  it("parses a valid verdict with a timezone offset", () => {
    expect(OracleVerdict.parse(validVerdict).verdict).toBe("not_reachable");
  });

  it("rejects an unknown oracle, a bad timestamp and a bad base sha", () => {
    expect(OracleVerdict.safeParse({ ...validVerdict, oracle: "vibes" }).success).toBe(false);
    expect(OracleVerdict.safeParse({ ...validVerdict, observedAt: "last night" }).success).toBe(false);
    expect(OracleVerdict.safeParse({ ...validVerdict, baseSha: "main" }).success).toBe(false);
  });
});

describe("TriageDecision, FixResult, RungResult", () => {
  it("parse valid fixtures", () => {
    expect(TriageDecision.parse(validTriage).lessonIds).toEqual([]);
    expect(FixResult.parse(validFix).usd).toBe(0.31);
    expect(RungResult.parse(validRung).pass).toBe(true);
  });

  it("reject invalid fixtures", () => {
    expect(TriageDecision.safeParse({ ...validTriage, action: "yolo" }).success).toBe(false);
    expect(FixResult.safeParse({ ...validFix, usd: -1 }).success).toBe(false);
    expect(FixResult.safeParse({ ...validFix, branch: "fix/lodash" }).success).toBe(false);
    expect(FixResult.safeParse({ ...validFix, exitCode: 0.5 }).success).toBe(false);
    expect(RungResult.safeParse({ ...validRung, rung: "vibe_check" }).success).toBe(false);
  });
});

describe("VEX enums", () => {
  it("cover the four OpenVEX statuses and five justifications", () => {
    expect(VexStatus.options).toHaveLength(4);
    expect(VexJustification.options).toHaveLength(5);
    expect(VexJustification.safeParse("requires_environment").success).toBe(false);
  });
});

describe("helpers", () => {
  it("parseHandOff returns data or throws a ContractError naming the step", () => {
    expect(parseHandOff(Finding, validFinding, "intake").id).toBe("GHSA-r5fr-rjxr-66jc");
    expect(() => parseHandOff(Finding, { source: "osv" }, "intake")).toThrow(ContractError);
    try {
      parseHandOff(Finding, { source: "osv" }, "intake");
    } catch (e) {
      expect((e as ContractError).step).toBe("intake");
      expect((e as Error).message).toMatch(/contract failed at intake/);
    }
  });

  it("builds keys and branches", () => {
    expect(idempotencyKey("GHSA-x", BASE)).toBe(`lc:GHSA-x:${BASE}`);
    expect(fixBranch("GHSA-x", BASE)).toBe("lc/GHSA-x/a1b2c3d");
    expect(() => fixBranch("GHSA-x", "HEAD")).toThrow();
  });
});
