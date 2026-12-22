# PRD: Lucubra

Status: draft for the Night Shift build, 18 Dec 2026. Owner: Aaryan (guglxni). Deadline: Wed 23 Dec 2026, 11:59 PM IST.

## 1. Problem

A team that ships Node services gets dozens of dependency advisories a week. Most are not exploitable in that codebase. Today the team either upgrades blindly or dismisses alerts with no recorded reason. When a customer or auditor asks "were you affected, and how do you know?", the answer is a guess.

Published VEX data does not solve this either. Across 129,986 vendor documents, Nair found that one large supplier gives no reason on 8.8 million `not_affected` statements, that suppliers disagree on 9.2% to 28.9% of comparable cases, and that 281,259 files were deleted with no withdrawal record ([arXiv 2612.06042](https://arxiv.org/pdf/2612.06042), preprint).

## 2. Users

| User | Need | What they read |
| --- | --- | --- |
| Security or platform lead (buyer) | Fewer false alarms, defensible answers to customers, CRA readiness | Morning report, OpenVEX feed, as-of answers |
| Developer on the team | Fixes that do not break the build, no surprise merges in risky paths | Draft PRs with receipts, approval queue |
| Auditor or customer | Proof that a claim was checked, when, and what changed | Signed statements, `lucubra verify` output, withdrawal records |
| Hackathon judge | Real agent work, all three tools used together, plug test, 6-hour log | README, demo video, run log, SonarQube project |

## 3. Goals

G1. Every published `not_affected` statement carries a justification, at least one evidence item, an assessment time separate from the document time, and a signature.

G2. Every `fixed` statement links to a merged PR that passed the verification ladder and a green SonarQube gate.

G3. A statement whose evidence changes is superseded, never edited or deleted, and the withdrawal is in the log.

G4. The night survives `kill -9` at any step and finishes without duplicate PRs, branches or log entries.

G5. The night respects a dollar budget and stops cleanly when it is spent.

G6. A judge can reproduce the core claims from the repo in under 15 minutes: run `verify`, run `plug-test`, scan with Grype before and after the feed.

## 4. Non-goals

- Languages other than TypeScript and JavaScript in the target app.
- Multi-repo or organisation-wide scanning.
- SonarQube Advanced Security or Vortex features (paid).
- Keyless Sigstore signing and public Rekor entries (stretch only).
- OSCAL output. Renovate (AGPL). Automatic merges into `auth/`, `payments/`, `migrations/` or `.github/workflows/`.

## 5. Features

| ID | Feature | Priority | Acceptance |
| --- | --- | --- | --- |
| F1 | Advisory intake | Must | OSV-Scanner JSON for the target lockfile and SonarQube issues parse into `Finding` records with Zod |
| F2 | Fast path | Must | Dev-only or unbundled package produces `component_not_present` with lockfile and bundle evidence, no LLM call |
| F3 | Tracer | Must | Jelly reports reachable or not reachable for the vulnerable function, with the path saved as evidence |
| F4 | Prober | Must | Tirion writes a probe test; it runs in an isolated worktree; spy result recorded; a mutation that removes the guard makes it fail |
| F5 | Oracle fusion and promotion | Must | Omega ground-truth contract with quorum 2, distinct kinds, refutation required, 24-hour freshness; only durable claims publish |
| F6 | Justifier and Refuter debate | Should | Two Tirion agents argue the justification with CWE-specific prompts; disagreement yields `under_investigation` |
| F7 | Fixer and verification ladder | Must | Eight rungs; PR merges only when all pass and the SonarQube gate is green |
| F8 | Mitigator | Should | Inline guard plus `action_statement` for affected with no fixed version, queued for approval |
| F9 | OpenVEX publish | Must | vexctl loads it unchanged (`vexctl merge` round trip; vexctl v0.4.4 has no `validate` command); Grype with `--vex` drops the not-affected findings |
| F10 | Evidence log | Must | DSSE envelopes in an RFC 9162 tree; `lucubra verify` checks signatures, inclusion and consistency; RFC test vectors pass |
| F11 | Bitemporal memory and as-of recall | Must | Supersession keeps the old record; a query with `asOf` returns what was true then |
| F12 | Nightly re-proof | Must | A merge that changes reachability, or a statement older than its freshness budget, triggers re-proof; flips are logged |
| F13 | Durable run and plug test | Must | `plug-test` kills the worker mid-probe and the restart finishes with no duplicates |
| F14 | Budgets, approvals, tracing | Must | Spend ledger stops the run at the cap; risky paths queue; OTLP traces and JSONL run log |
| F15 | Morning report | Must | One page: statements, re-proofs, withdrawals, disagreements, KEV, calibration, spend, open questions |
| F16 | SonarQube write-back | Should | After approval, issue status set through the SonarQube MCP server with the statement id in the comment |
| F17 | Calibration night | Should | Tirion run on a VEX-Bench subset with a spend cap; verdict F1 and justification macro-F1 reported with intervals |
| F18 | Learner | Could | Omega dream run turns refuted claims and failed fixes into lessons the next night reads |
| F19 | Hotspot desk, customer letters | Could | Cut first if time is short |

## 6. Metrics

| Metric | Target for the demo | How measured |
| --- | --- | --- |
| Grype findings removed by the feed | All seeded not-reachable advisories | `grype dir:target-app` before and after `--vex` |
| Statements with all four Nair properties | 100% of published | Schema check in `verify` |
| False `not_affected` on seeded reachable cases | 0 | Seeded ground truth in the target app |
| Plug test | Pass, no duplicates | `plug-test` output plus log consistency proof |
| Unattended run | 6 hours or more | Run log timestamps |
| Calibration | Report, not a target | VEX-Bench verdict F1 and justification macro-F1 with Wilson intervals |
| Spend per night | Under the cap set in `--budget-usd` | Spend ledger |

## 7. Constraints

- Tirion is the main build tool. Omega packages come from `@future-agi/omega-*` only. Node 22.18 or newer.
- Public repo started during the hackathon, README lists every AI tool used.
- SonarQube Cloud project with the gate passing on `main`.
- Team of up to four, all registered. No employer code.

## 8. Risks

| Risk | Effect | Mitigation |
| --- | --- | --- |
| SonarQube taint issues need a public project on the free plan | One oracle missing | Make the SonarQube project public early, or run with three oracles and say so |
| Jelly misses dynamic calls | False `not_in_execute_path` | Probe and Refuter must agree; quorum needs distinct kinds |
| Tirion custom-agent format undocumented | Agents do not load | Day-one check with `tirion help`; fall back to prompt files passed with `-p @file` |
| Probe is a weak oracle | Overclaims | Mutation check on the guard; probe alone never promotes |
| Budget overrun | Night stops early | Spend ledger, KEV-first queue, fast path first |
| Omega API names differ from docs | Build delay | Day-one import check against `@future-agi/omega-core` 1.5.0 |

## 9. Open questions

Tracked in [docs/VERIFICATION-LOG.md](docs/VERIFICATION-LOG.md) under "Open checks".
