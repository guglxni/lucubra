/**
 * Promotion: turn the oracle verdicts for one advisory into a VEX decision
 * through Omega's Reality Harness, under the lc-vex-v1 contract.
 *
 *   passed              -> not_affected (with justification from the caller)
 *   failed (any veto)   -> affected
 *   oracle_insufficient -> under_investigation (needs_human)
 */
import { createRealityHarness, type GroundTruthReceipt, type GroundTruthCheckStatus } from "@future-agi/omega-core";
import { OracleVerdict, parseHandOff, type VexStatus } from "../contracts.ts";
import { FRESHNESS_MS, ORACLE_TRUST, REQUIRED_VERIFIER_KINDS, vexContract } from "./contract.ts";

export interface PromotionInput {
  statementId: string;
  findingId: string;
  baseSha: string;
  verdicts: OracleVerdict[];
  now: Date;
  /** Keep a would-be not_affected decision under human review. Never softens affected. */
  contested?: string;
}

export interface PromotionOutcome {
  status: Extract<VexStatus, "not_affected" | "affected" | "under_investigation">;
  reason: string;
  /** Oracles whose verdicts counted (fresh and for this commit). */
  counted: string[];
  /** Oracles left out, with why. */
  excluded: string[];
  receipt: GroundTruthReceipt;
}

function checkStatus(v: OracleVerdict): GroundTruthCheckStatus {
  // For a verifier, not_reachable confirms the claim. For the refuter,
  // not_reachable means it tried to find a path and failed: Omega's "passed".
  if (v.verdict === "not_reachable") return "passed";
  if (v.verdict === "reachable") return "failed";
  return "oracle_insufficient";
}

function isFresh(v: OracleVerdict, baseSha: string, now: Date): string | null {
  if (!baseSha.startsWith(v.baseSha) && !v.baseSha.startsWith(baseSha)) return `observed on ${v.baseSha}, not ${baseSha}`;
  const age = now.getTime() - Date.parse(v.observedAt);
  if (age > FRESHNESS_MS) return `older than 24 h`;
  if (age < -5 * 60 * 1000) return `observed in the future`;
  return null;
}

export async function promote(input: PromotionInput): Promise<PromotionOutcome> {
  const verdicts = input.verdicts.map((v, i) => parseHandOff(OracleVerdict, v, `promote.verdicts[${i}]`));
  const counted: OracleVerdict[] = [];
  const excluded: string[] = [];
  const seen = new Set<string>();
  for (const v of verdicts) {
    if (v.oracle === "fastpath") { excluded.push("fastpath: decided before promotion, never part of the quorum"); continue; }
    if (seen.has(v.oracle)) { excluded.push(`${v.oracle}: duplicate verdict`); continue; }
    const stale = isFresh(v, input.baseSha, input.now);
    if (stale) { excluded.push(`${v.oracle}: ${stale}`); continue; }
    seen.add(v.oracle);
    counted.push(v);
  }

  const harness = createRealityHarness({
    now: () => input.now.getTime(),
    newId: (prefix) => `${prefix}_${input.statementId}`,
    oracles: counted.map((v) => ({
      id: v.oracle,
      kind: v.kind,
      trustTier: ORACLE_TRUST[v.oracle],
      independent: true,
      role: isRefuter(v) ? ("refuter" as const) : ("verifier" as const),
      run: () => ({
        checks: [
          {
            id: v.oracle,
            status: checkStatus(v),
            oracleKind: v.kind,
            trustTier: ORACLE_TRUST[v.oracle],
            assertions: [`${v.oracle} reports ${v.verdict} for ${input.findingId}`],
            evidenceRefs: [v.evidenceRef],
            summary: v.detail,
          },
        ],
      }),
    })),
  });

  const receipt = await harness.verify({
    subject: { kind: "vex_statement", id: input.statementId, ref: input.baseSha },
    contract: vexContract,
  });

  const names = counted.map((v) => v.oracle);
  if (receipt.status === "failed") {
    return { status: "affected", reason: quorumReason(receipt) ?? "an oracle found the vulnerable code reachable", counted: names, excluded, receipt };
  }
  if (receipt.status !== "passed" && receipt.status !== "warning") {
    return { status: "under_investigation", reason: quorumReason(receipt) ?? "not enough evidence", counted: names, excluded, receipt };
  }
  // Omega counts the refuter toward the quorum. Lucubra also needs the two
  // verifier kinds, so jelly plus a refuter alone cannot promote.
  const verifierKinds = new Set(counted.filter((v) => !isRefuter(v) && ORACLE_TRUST[v.oracle] === "strong" && checkStatus(v) === "passed").map((v) => v.kind));
  const missing = REQUIRED_VERIFIER_KINDS.filter((k) => !verifierKinds.has(k));
  if (missing.length) {
    return { status: "under_investigation", reason: `quorum met but no ${missing.join(" or ")} verifier passed`, counted: names, excluded, receipt };
  }
  if (input.contested !== undefined) {
    return { status: "under_investigation", reason: input.contested, counted: names, excluded, receipt };
  }
  return { status: "not_affected", reason: quorumReason(receipt) ?? "quorum met", counted: names, excluded, receipt };
}

export function isRefuter(v: OracleVerdict): boolean {
  return v.oracle === "refuter" || v.oracle === "tirion_refuter";
}

function quorumReason(r: GroundTruthReceipt): string | undefined {
  const q = r.checks.find((c) => c.id === "reality-harness:quorum");
  return q?.summary;
}
