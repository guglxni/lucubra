import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/audit/canonical.ts";
import { verifyEnvelope } from "../src/audit/dsse.ts";
import { AssessmentPredicate, Statement, buildStatement, statementId } from "../src/audit/statement.ts";
import { signTreeHead, verifyTreeHead } from "../src/audit/sth.ts";
import { COMMIT, REPO, notAffected, priv, pub } from "./helpers/audit.ts";
import { generateKeyPairSync } from "node:crypto";

describe("canonicalJson", () => {
  it("sorts keys, drops undefined and has no whitespace", () => {
    expect(canonicalJson({ b: 1, a: [true, null, "x"], c: undefined })).toBe('{"a":[true,null,"x"],"b":1}');
  });

  it("refuses floats and other non-JSON values", () => {
    expect(() => canonicalJson({ usd: 0.5 })).toThrow();
    expect(() => canonicalJson({ f: () => 1 })).toThrow();
  });
});

describe("Statement", () => {
  it("builds and signs a not_affected assessment that verifies", () => {
    const env = notAffected("GHSA-35jh-r3h4-6jhm");
    const r = verifyEnvelope(env, [pub]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const s = Statement.parse(JSON.parse(r.payload.toString("utf8")));
      expect(s.predicate.statementId).toBe("lc-stmt:GHSA-35jh-r3h4-6jhm:a1b2c3d");
      expect(s.subject[0]!.digest).toEqual({ gitCommit: COMMIT });
    }
  });

  it("requires a justification and evidence for not_affected", () => {
    const base = { kind: "assessment", statementId: statementId("GHSA-x", COMMIT), finding: { source: "osv", id: "GHSA-x" }, decision: "not_affected" };
    expect(AssessmentPredicate.safeParse(base).success).toBe(false);
    expect(AssessmentPredicate.safeParse({ ...base, justification: "component_not_present" }).success).toBe(false);
  });

  it("requires a withdrawal to name both statements and a reason", () => {
    const w = { kind: "withdrawal", statementId: statementId("GHSA-x", COMMIT), finding: { source: "osv", id: "GHSA-x" }, decision: "withdrawn" };
    expect(AssessmentPredicate.safeParse(w).success).toBe(false);
  });

  it("rejects a short commit in the subject", () => {
    expect(() => buildStatement(REPO, "a1b2c3d", { kind: "fix", statementId: statementId("GHSA-x", COMMIT), finding: { source: "osv", id: "GHSA-x" }, decision: "fixed" })).toThrow();
  });
});

describe("signed tree heads", () => {
  const head = { size: 3, rootHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", timestamp: "2026-12-21T02:30:00.000Z" };

  it("round-trips", () => {
    expect(verifyTreeHead(signTreeHead(head, priv), [pub])).toBe(true);
  });

  it("fails if size, root or time change, or the key is unknown", () => {
    const sth = signTreeHead(head, priv);
    expect(verifyTreeHead({ ...sth, size: 4 }, [pub])).toBe(false);
    expect(verifyTreeHead({ ...sth, rootHash: "0".repeat(64) }, [pub])).toBe(false);
    expect(verifyTreeHead({ ...sth, timestamp: "2026-12-21T02:31:00.000Z" }, [pub])).toBe(false);
    expect(verifyTreeHead(sth, [generateKeyPairSync("ed25519").publicKey])).toBe(false);
  });
});
