import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  beliefAsOf,
  beliefHistory,
  openBeliefs,
  rebuildFromLog,
  recordBelief,
  type BeliefInput,
} from "../src/memory/beliefs.ts";
import { EvidenceLog } from "../src/audit/log.ts";
import { toHex } from "../src/audit/merkle.ts";
import { buildStatement, signStatement, statementId } from "../src/audit/statement.ts";
import { COMMIT, COMMIT2, REPO, priv, pub } from "./helpers/audit.ts";

const FINDING = "GHSA-test-0001";
const YESTERDAY = "2026-12-20T02:11:00Z";
const TODAY = "2026-12-21T02:11:00Z";
const SID_OLD = statementId(FINDING, COMMIT);
const SID_NEW = statementId(FINDING, COMMIT2);

function tempFile(name = "beliefs.json"): string {
  return join(mkdtempSync(join(tmpdir(), "lc-beliefs-")), name);
}

function oldBelief(overrides: Partial<BeliefInput> = {}): BeliefInput {
  return {
    statementId: SID_OLD,
    findingId: FINDING,
    decision: "not_affected",
    justification: "vulnerable_code_not_in_execute_path",
    baseSha: COMMIT,
    reason: "no call path reaches the vulnerable function",
    validFrom: YESTERDAY,
    leafHash: "a".repeat(64),
    ...overrides,
  };
}

function newBelief(overrides: Partial<BeliefInput> = {}): BeliefInput {
  return {
    statementId: SID_NEW,
    findingId: FINDING,
    decision: "affected",
    baseSha: COMMIT2,
    reason: "upgrade to the fixed version",
    validFrom: TODAY,
    leafHash: "b".repeat(64),
    ...overrides,
  };
}

function oracleAt(observedAt: string, verdict: "reachable" | "not_reachable") {
  return {
    oracle: "jelly" as const,
    kind: "static_analysis" as const,
    verdict,
    evidenceRef: "sha256:" + "c".repeat(64),
    observedAt,
  };
}

function logWithFlip(root: string): EvidenceLog {
  const log = new EvidenceLog(root).init();
  log.append(
    signStatement(
      buildStatement(REPO, COMMIT, {
        kind: "assessment",
        statementId: SID_OLD,
        finding: { source: "osv", id: FINDING },
        decision: "not_affected",
        justification: "vulnerable_code_not_in_execute_path",
        impactStatement: "no call path reaches the vulnerable function",
        oracles: [oracleAt(YESTERDAY, "not_reachable")],
      }),
      priv,
    ),
  );
  log.append(
    signStatement(
      buildStatement(REPO, COMMIT2, {
        kind: "assessment",
        statementId: SID_NEW,
        finding: { source: "osv", id: FINDING },
        decision: "affected",
        reason: "upgrade to the fixed version",
        oracles: [oracleAt(TODAY, "reachable")],
      }),
      priv,
    ),
  );
  return log;
}

describe("belief memory", () => {
  it("keeps yesterday's answer for yesterday after a flip", async () => {
    const memory = openBeliefs(tempFile());
    await recordBelief(memory, oldBelief());
    await recordBelief(memory, newBelief());

    const yesterday = await beliefAsOf(memory, FINDING, "2026-12-20T12:00:00Z");
    expect(yesterday?.statementId).toBe(SID_OLD);
    expect(yesterday?.decision).toBe("not_affected");
    expect(yesterday?.justification).toBe("vulnerable_code_not_in_execute_path");

    const today = await beliefAsOf(memory, FINDING, "2026-12-21T12:00:00Z");
    expect(today?.statementId).toBe(SID_NEW);
    expect(today?.decision).toBe("affected");

    const history = await beliefHistory(memory, FINDING);
    expect(history.map((b) => b.statementId)).toEqual([SID_OLD, SID_NEW]);
    expect(history[0]?.validTo).toBe(TODAY);
    expect(history[0]?.supersededBy).toBe(SID_NEW);
    expect(history[0]?.invalidatedAt).toBe(TODAY);
    expect(history[1]?.supersedes).toBe(SID_OLD);
    expect(history[1]?.validTo).toBeUndefined();
  });

  it("returns null before the first belief was valid", async () => {
    const memory = openBeliefs(tempFile());
    await recordBelief(memory, oldBelief());
    expect(await beliefAsOf(memory, FINDING, "2026-12-19T00:00:00Z")).toBeNull();
    expect(await beliefAsOf(memory, "GHSA-other", YESTERDAY)).toBeNull();
  });

  it("does nothing when the same statementId is recorded twice", async () => {
    const memory = openBeliefs(tempFile());
    const first = await recordBelief(memory, oldBelief());
    const second = await recordBelief(memory, oldBelief({ decision: "affected", reason: "different text, same id" }));

    expect(second.id).toBe(first.id);
    const history = await beliefHistory(memory, FINDING);
    expect(history).toHaveLength(1);
    expect(history[0]?.decision).toBe("not_affected");
  });

  it("survives being closed and reopened", async () => {
    const path = tempFile();
    const first = openBeliefs(path);
    await recordBelief(first, oldBelief());
    first.close();

    const reopened = openBeliefs(path);
    expect((await beliefAsOf(reopened, FINDING, YESTERDAY))?.decision).toBe("not_affected");

    await recordBelief(reopened, newBelief());
    reopened.close();

    const third = openBeliefs(path);
    expect(await beliefHistory(third, FINDING)).toHaveLength(2);
    expect((await beliefAsOf(third, FINDING, TODAY))?.decision).toBe("affected");
    expect((await beliefAsOf(third, FINDING, YESTERDAY))?.decision).toBe("not_affected");
  });

  it("rebuilds the same history from the signed log", async () => {
    const log = logWithFlip(mkdtempSync(join(tmpdir(), "lc-belief-log-")));
    const memory = openBeliefs(tempFile());
    await rebuildFromLog(memory, log, [pub]);

    const history = await beliefHistory(memory, FINDING);
    expect(history.map((b) => b.decision)).toEqual(["not_affected", "affected"]);
    expect(history.map((b) => b.validFrom)).toEqual([YESTERDAY, TODAY]);
    expect(history[0]?.leafHash).toBe(toHex(log.leaves()[0]!.leafHash));
    expect(history[1]?.leafHash).toBe(toHex(log.leaves()[1]!.leafHash));
    expect(history[0]?.supersededBy).toBe(SID_NEW);
    expect(history[1]?.supersedes).toBe(SID_OLD);

    expect((await beliefAsOf(memory, FINDING, YESTERDAY))?.decision).toBe("not_affected");
    expect((await beliefAsOf(memory, FINDING, TODAY))?.decision).toBe("affected");
  });

  it("can rebuild into a reopened store without duplicating records", async () => {
    const log = logWithFlip(mkdtempSync(join(tmpdir(), "lc-belief-log-")));
    const path = tempFile();
    const first = openBeliefs(path);
    await rebuildFromLog(first, log, [pub]);
    first.close();

    const reopened = openBeliefs(path);
    await rebuildFromLog(reopened, log, [pub]);
    expect(await beliefHistory(reopened, FINDING)).toHaveLength(2);
  });
});