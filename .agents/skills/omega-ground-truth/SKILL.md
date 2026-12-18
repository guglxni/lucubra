---
name: omega-ground-truth
description: Writing the promotion contract, oracle receipts and promotion decisions for VEX statements with Omega ground truth. Use when touching src/vex/contract.ts or promote.ts.
---

# Ground truth and promotion

Contract (see DESIGN section 6 and docs/math/02-oracle-fusion.md):

```ts
createGroundTruthContract({
  subjectKind: "vex_statement",
  requiredTrustTier: "strong",
  allowedOracleKinds: ["static_analysis", "execution", "model_judge", "external"],
  insufficientDisposition: "needs_human",
  freshnessMs: 86_400_000,
  quorum: { minDecisiveOracles: 2, minDistinctKinds: 2, minIndependentOracles: 2, requireRefutation: true, rejectWarnings: false, maxOracles: 5 },
  metadata: { version: "lc-vex-v1" },
});
```

Steps:

1. Map each `OracleVerdict` to an Omega oracle verdict with its kind. Jelly and dependency-cruiser are both `static_analysis`; probe is `execution`; Refuter and debate are `model_judge`; SonarQube taint is `static_analysis` (a different tool, same kind).
2. Build a receipt with `createGroundTruthReceipt` including evidence refs (artifact sha256) and observation times.
3. Call `decidePromotion`. Any decisive failed verdict fails the quorum receipt. Stale receipts fail the freshness rule.
4. On promote: write the statement as a `durable` memory record and append its envelope to the log.
5. On `needs_human`: publish `under_investigation` and add a morning question.

Tests (`test/promote.test.ts`) must cover: one oracle never promotes; two same-kind oracles never promote; probe plus Jelly plus a failed refuter promotes; any refute blocks; a 25-hour-old receipt fails.

Do not lower any quorum or freshness value to make a test pass.
