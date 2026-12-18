# DESIGN

Detailed design: contracts, schemas, algorithms, repo layout. Read [ARCHITECTURE.md](ARCHITECTURE.md) first. Formulas are in [docs/math/](docs/math/README.md).

## 1. Repo layout (target)

```
lucubra/
  AGENTS.md  CLAUDE.md  PLAN.md  ...docs
  package.json  tsconfig.json  vitest.config.ts  stryker.config.json
  .dependency-cruiser.cjs  sonar-project.properties
  .github/workflows/sonar.yml
  .tirion/agents/{prober,tracer,justifier,refuter,fixer,critic}.md
  .tirion/hooks.json
  .agents/skills/<name>/SKILL.md      (.claude/skills -> ../.agents/skills)
  prompts/                            task file templates
  scripts/hooks/guard-paths.sh  scripts/bootstrap.sh
  bin/lucubra.ts                  night | verify | plug-test | report | calibrate
  src/
    contracts.ts                      Zod schemas (section 2)
    crew.ts  night.ts  budget.ts  keys.ts
    scout/{osv.ts,sonar.ts,kev.ts,epss.ts}
    triage/{rank.ts,fastpath.ts,policy.ts}
    probe/{task.ts,run.ts,mutate.ts}
    oracle/{jelly.ts,depcruise.ts,probe.ts,sonar-taint.ts,refuter.ts}
    vex/{contract.ts,promote.ts,openvex.ts,supersede.ts,map-vexbench.ts}
    fixer/{tirion.ts,worktree.ts,guard.ts}
    verify/{diff.ts,repro.ts,suite.ts,coverage.ts,mutation.ts,critic.ts,gate.ts,merge.ts}
    audit/{statement.ts,dsse.ts,merkle.ts,sth.ts,verify.ts}
    learn/{signals.ts,lessons.ts}
    report/{morning.ts,page.ts}
  test/
    vectors/rfc9162.ts  vectors/dsse.ts
    contracts.test.ts  merkle.test.ts  dsse.test.ts  idempotency.test.ts  promote.test.ts
  probes/<advisory-id>/probe.test.ts  (written by Tirion)
  vex/lucubra.openvex.json
  evidence/  (on the evidence branch)
  runs/  report/
  target-app/  (git submodule or separate repo, seeded advisories)
```

## 2. Contracts (Zod, `src/contracts.ts`)

```ts
import { z } from "zod";

export const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const IdemKey = z.string().regex(/^lc:[^:]+:[a-f0-9]{7,40}$/);

export const Finding = z.object({
  source: z.enum(["osv", "sonarqube"]),
  id: z.string(),                         // GHSA-..., CVE-..., or SonarQube issue key
  aliases: z.array(z.string()).default([]),
  rule: z.string().optional(),            // SonarQube rule key or CWE
  severity: z.string(),
  package: z.object({ ecosystem: z.literal("npm"), name: z.string(), version: z.string() }).optional(),
  fixedVersion: z.string().nullable().optional(),
  vulnerableSymbols: z.array(z.string()).default([]),  // e.g. ["lodash.template"]
  file: z.string().optional(),
  lines: z.tuple([z.number(), z.number()]).optional(),
  kev: z.boolean().default(false),
  epss: z.number().min(0).max(1).nullable().default(null),
});

export const OracleKind = z.enum(["static_analysis", "execution", "model_judge", "external", "human_review"]);
export const OracleVerdict = z.object({
  oracle: z.enum(["jelly", "depcruise", "probe", "sonar_taint", "refuter", "fastpath"]),
  kind: OracleKind,
  verdict: z.enum(["reachable", "not_reachable", "unknown"]),
  evidenceRef: z.string(),                // path or sha256 of the artifact
  detail: z.string(),
  observedAt: z.string().datetime(),
  baseSha: z.string(),
});

export const TriageDecision = z.object({
  findingId: z.string(),
  action: z.enum(["fastpath", "assess", "fix", "queue-for-approval", "skip"]),
  score: z.number(),
  reasons: z.array(z.string()),
  lessonIds: z.array(z.string()).default([]),
  idempotencyKey: IdemKey,
});

export const FixResult = z.object({
  idempotencyKey: IdemKey,
  branch: z.string(),
  tirionSessionId: z.string(),
  outcome: z.string(),
  exitCode: z.number().int(),
  usd: z.number().nonnegative(),
  diffSha256: Sha256,
});

export const RungResult = z.object({
  rung: z.enum(["diff_policy", "repro", "suite", "coverage", "mutation", "kill_survivors", "critic", "gate"]),
  pass: z.boolean(),
  detail: z.string(),
  artifactSha256: Sha256.optional(),
});

export const VexStatus = z.enum(["not_affected", "affected", "fixed", "under_investigation"]);
export const VexJustification = z.enum([
  "component_not_present",
  "vulnerable_code_not_present",
  "vulnerable_code_not_in_execute_path",
  "vulnerable_code_cannot_be_controlled_by_adversary",
  "inline_mitigations_already_exist",
]);
```

Every hand-off between steps is parsed with these schemas. A parse failure fails the step; it never passes through.

## 3. Evidence-carrying OpenVEX statement

OpenVEX v0.2.0 field names, from [openvex/spec OPENVEX-SPEC.md](https://github.com/openvex/spec/blob/main/OPENVEX-SPEC.md). Lucubra fills `status_notes` with evidence ids, because the spec has no evidence field; the evidence itself lives in the signed receipt that the log holds.

```json
{
  "@context": "https://openvex.dev/ns/v0.2.0",
  "@id": "https://github.com/guglxni/lucubra/vex/lucubra.openvex.json#2026-12-21",
  "author": "Lucubra <lucubra@users.noreply.github.com>",
  "timestamp": "2026-12-21T02:14:09Z",
  "version": 4,
  "statements": [
    {
      "@id": "lc-stmt:GHSA-35jh-r3h4-6jhm:a1b2c3d",
      "vulnerability": { "name": "GHSA-35jh-r3h4-6jhm", "aliases": ["CVE-2021-23337"] },
      "timestamp": "2026-12-21T02:11:40Z",
      "products": [{ "@id": "pkg:github/guglxni/lucubra-target@a1b2c3d",
                     "subcomponents": [{ "@id": "pkg:npm/lodash@4.17.20" }] }],
      "status": "not_affected",
      "justification": "vulnerable_code_not_in_execute_path",
      "impact_statement": "The app imports lodash only for get(); no public entry point reaches template().",
      "status_notes": "evidence: jelly:sha256:..., probe:probes/GHSA-35jh-r3h4-6jhm, refuter:failed; receipt leaf 000042; supersedes none"
    }
  ]
}
```

CVE-2021-23337 is the alias osv.dev lists for GHSA-35jh-r3h4-6jhm (checked 18 Dec 2026). `lodash@4.17.20` also carries GHSA-r5fr-rjxr-66jc (CVE-2026-4800, `_.template` `options.imports` key names, fixed in 4.18.0), so the demo publishes two statements on the same function, and the Fixer's target version for both is 4.18.0 or later.

The four properties Lucubra enforces on every `not_affected` statement (Nair's fixes):

| Property | Where it lives | Checked by |
| --- | --- | --- |
| Specific justification | `justification` (never empty), plus `impact_statement` | `verify` schema rule |
| Evidence | `status_notes` evidence ids, receipt predicate `oracles[]` | `verify` resolves every id to a leaf |
| Assessment time apart from document time | statement `timestamp` = promotion time; document `timestamp` = publish time | `verify` rejects equal-by-copy only when the receipt shows a different `observedAt` |
| Withdrawal record | a `withdrawal` leaf naming the old statement id and the new one | `verify` checks every superseded id has one |

## 4. Receipt predicate (in-toto Statement v1)

```json
{
  "_type": "https://in-toto.io/Statement/v1",
  "subject": [{ "name": "git+https://github.com/guglxni/lucubra-target@refs/heads/main",
                "digest": { "gitCommit": "<sha>" } }],
  "predicateType": "https://github.com/guglxni/lucubra/predicates/assessment/v0.1",
  "predicate": {
    "kind": "assessment | fix | withdrawal",
    "finding": { "source": "osv", "id": "GHSA-...", "rule": "CWE-94", "severity": "high" },
    "decision": "not_affected | affected | fixed | under_investigation | merged | refused | deferred",
    "justification": "vulnerable_code_not_in_execute_path",
    "oracles": [{ "oracle": "jelly", "kind": "static_analysis", "verdict": "not_reachable",
                  "evidenceRef": "sha256:...", "observedAt": "..." }],
    "promotion": { "contract": "lc-vex-v1", "quorumMet": true, "refuted": false, "freshUntil": "..." },
    "ladder": [{ "rung": "coverage", "pass": true, "artifactSha256": "..." }],
    "pullRequest": 42,
    "supersedes": "lc-stmt:...",
    "agent": { "tirionSessionId": "...", "usd": 0.41 },
    "run": { "omegaRunId": "...", "step": "...", "idempotencyKey": "lc:GHSA-...:a1b2c3d" }
  }
}
```

For a refused or deferred fix the subject digest is `{"sha256": "<patch sha256>"}`. For the VEX attestation published next to the feed, use predicate type `https://openvex.dev/ns` as in [openvex/spec ATTESTING.md](https://github.com/openvex/spec/blob/main/ATTESTING.md) (that is what `vexctl attest` emits).

## 5. Verification ladder

Each rung returns a `RungResult`. First failure stops the ladder and produces a `refused` receipt.

| # | Rung | Pass condition | Tool |
| --- | --- | --- | --- |
| 1 | Diff policy | No deleted or skipped tests, no `.only`/`.skip`, no reflection or `eval`, nothing under fail-closed paths, diff under the size cap | `src/verify/diff.ts` |
| 2 | Reproduction | The hidden repro or probe test fails on the base commit and passes on the branch. Dependency upgrades skip this and instead require the OSV advisory gone and no new advisory | Vitest, `osv-scanner` |
| 3 | Full suite | All tests pass | Vitest |
| 4 | Changed-line coverage | 100% of added or changed executable lines covered (lcov ∩ diff) | `@vitest/coverage-v8` |
| 5 | Mutation | Stryker on changed ranges (`--mutate src/file.ts:12-30`) meets `thresholds.break`; a mutant that removes the guard must make the probe fail | `@stryker-mutator/core` |
| 6 | Kill survivors | One Tirion round to add tests for surviving mutants, then rung 5 again | Tirion |
| 7 | Critic | Tirion `--mode ask` review with the Critic agent; veto only, never approves alone | Tirion |
| 8 | Gate | SonarQube PR analysis gate green, then merge with `gh api -X PUT repos/{o}/{r}/pulls/{n}/merge` | SonarQube, `gh` |

Why the ladder: patches that pass the given tests often overfit them ([Smith et al., FSE 2015](https://people.cs.umass.edu/~brun/pubs/pubs/Smith15fse.pdf)); mutation-guided tests catch more of that ([Meta ACH, arXiv 2501.12862](https://arxiv.org/abs/2501.12862)). See [docs/math/06-verification-ladder.md](docs/math/06-verification-ladder.md).

## 6. Promotion contract (Omega)

```ts
import { createGroundTruthContract } from "@future-agi/omega-core"; // confirm export on day one

export const vexContract = createGroundTruthContract({
  subjectKind: "vex_statement",
  requiredTrustTier: "strong",
  allowedOracleKinds: ["static_analysis", "execution", "model_judge", "external"],
  insufficientDisposition: "needs_human",
  freshnessMs: 24 * 60 * 60 * 1000,
  quorum: {
    minDecisiveOracles: 2,
    minDistinctKinds: 2,
    minIndependentOracles: 2,
    requireRefutation: true,
    rejectWarnings: false,
    maxOracles: 5,
  },
  metadata: { version: "lc-vex-v1" },
});
```

Field names were read from the Omega source on 18 Dec 2026 (`createGroundTruthContract`, `quorum` policy, `insufficientDisposition`). The docs show imports from `@omega/core`; in this repo always import from `@future-agi/omega-core` and confirm the same names are exported (PLAN task T-003).

Independence rule: `jelly` and `depcruise` are both static analysis of the same source, so they count as one kind. `probe` (execution) plus `jelly` (static) is the minimum promotable pair, and the Refuter must also fail.

## 7. VEX-Bench categories and OpenVEX

VEX-Bench answers with one of 12 categories ([steven1518/vex-bench](https://github.com/steven1518/vex-bench)). Only `vulnerable` means exploitable. For the calibration night we map them to OpenVEX like this. **This mapping is our decision, not part of either spec.**

| VEX-Bench category | OpenVEX status | OpenVEX justification (or note) |
| --- | --- | --- |
| `false_positive` | not_affected | `vulnerable_code_not_present` |
| `code_not_present` | not_affected | `vulnerable_code_not_present` |
| `code_not_reachable` | not_affected | `vulnerable_code_not_in_execute_path` |
| `requires_configuration` | not_affected | `vulnerable_code_not_in_execute_path` + `impact_statement` naming the setting |
| `requires_dependency` | not_affected | `vulnerable_code_not_in_execute_path` + `impact_statement` naming the missing dependency |
| `requires_environment` | not_affected | `vulnerable_code_cannot_be_controlled_by_adversary` + `impact_statement` |
| `compiler_protected` | not_affected | `inline_mitigations_already_exist` |
| `runtime_protected` | not_affected | `inline_mitigations_already_exist` |
| `perimeter_protected` | not_affected | `impact_statement` only (perimeter controls are not inline) |
| `mitigating_control_protected` | not_affected | `inline_mitigations_already_exist` if the control is in the code, else `impact_statement` |
| `uncertain` | under_investigation | none |
| `vulnerable` | affected | `action_statement` required |

## 8. Idempotency

| Side effect | Key | State check before acting |
| --- | --- | --- |
| Worktree and branch | `lc:<id>:<baseSha>` used as branch name `lc/<id>/<baseSha7>` | branch exists? reuse |
| Tirion run | same key, saved `session_id` | saved session? `--resume`; exit 75 rerun |
| PR | same key in PR body | open PR with that key? reuse |
| Merge | PR number | already merged? skip |
| Log leaf | SHA-256 of the envelope | leaf hash already in tree? skip |
| SonarQube status write | issue key + statement id | status already set with that comment? skip |

## 9. Supersession

When re-proof gives a different answer:
1. Write a new statement with a new `@id` and `supersedes: <old id>` in its receipt.
2. In Omega memory, call the supersession planner so the old record gets `validTo` and `supersededBy`; never delete.
3. Append a `withdrawal` leaf that names both ids and the reason.
4. Regenerate the feed from memory as of now; the old statement disappears from the feed but stays in memory and the log.
5. As-of recall (`search` with `asOf`) still returns the old statement for dates before the flip.

## 10. Task file template for Tirion

Each Tirion call gets one short file (see [prompts/](prompts/)):

```
# Task: probe GHSA-35jh-r3h4-6jhm in lucubra-target@a1b2c3d
Vulnerable symbol: lodash.template (lodash < 4.17.21)
Goal: one Vitest file at probes/GHSA-35jh-r3h4-6jhm/probe.test.ts that drives each public HTTP route
with representative input and asserts whether lodash.template is called (vi.spyOn).
Acceptance: test runs with `npx vitest run probes/GHSA-35jh-r3h4-6jhm`; prints REACHED or NOT_REACHED.
Do not touch: src/, package.json, package-lock.json, any test outside probes/.
Start from: fix commit test (link in advisory), if present.
```

## 11. Errors and retries

| Error | Handling |
| --- | --- |
| Tirion exit 75 | Rerun with `--resume <session_id>` (safe) |
| Tirion exit 1 with approval request | Mark `deferred`, queue the question |
| Tirion exit 143 (timeout) | One retry with the same key, then `deferred` |
| `OmegaSpendBudgetExceededError` | Stop queue, write report, no retry |
| SonarQube gate pending | Poll with backoff up to the step timeout, then `deferred` |
| Zod parse failure | Fail the step, log the raw input hash |
