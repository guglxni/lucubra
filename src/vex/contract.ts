/**
 * The ground-truth contract for a not_affected claim (DESIGN section 6), built
 * with Omega's createGroundTruthContract. Omega enforces the quorum; Lucubra
 * adds two rules Omega leaves to the caller: evidence freshness and the
 * execution-plus-static minimum.
 */
import { createGroundTruthContract, type GroundTruthContract } from "@future-agi/omega-core";
import type { OracleName } from "../contracts.ts";

export const VEX_CONTRACT_VERSION = "lc-vex-v1";
export const FRESHNESS_MS = 24 * 60 * 60 * 1000;

export const vexContract: GroundTruthContract = createGroundTruthContract({
  id: VEX_CONTRACT_VERSION,
  subjectKind: "vex_statement",
  requiredTrustTier: "strong",
  allowedOracleKinds: ["static_analysis", "execution", "model_judge", "external"],
  insufficientDisposition: "needs_human",
  freshnessMs: FRESHNESS_MS,
  quorum: {
    minDecisiveOracles: 2,
    minDistinctKinds: 2,
    minIndependentOracles: 2,
    requireRefutation: true,
    rejectWarnings: false,
    maxOracles: 5,
  },
  metadata: { version: VEX_CONTRACT_VERSION },
});

/**
 * Trust tiers per oracle. depcruise only sees module edges, so it is medium and
 * the strong contract leaves it out; jelly carries the static-analysis vote.
 * The refuter is strong so the contract can require it, but it can only veto
 * or clear: Lucubra never lets it stand in for a verifier kind.
 */
export const ORACLE_TRUST: Record<OracleName, "strong" | "medium" | "weak"> = {
  probe: "strong",
  jelly: "strong",
  sonar_taint: "strong",
  refuter: "strong",
  tirion_refuter: "strong",
  depcruise: "medium",
  fastpath: "strong",
};

/** Verifier kinds a promotion needs besides the refuter (probe plus jelly at minimum). */
export const REQUIRED_VERIFIER_KINDS = ["execution", "static_analysis"] as const;
