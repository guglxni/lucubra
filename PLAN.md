# PLAN

One task per agent session. Pick the first task whose status is `todo` and whose dependencies are `done`. Do only that task. When its acceptance checks pass, change its status to `done`, add one line under "Log" at the bottom, commit, and stop.

Status values: `todo`, `doing` (put your session name after it), `done`, `blocked` (say why), `cut`.

Dates are IST. Deadline: Wed 23 Dec 2026, 11:59 PM.

## Schedule from Sat 19 Dec (IST; close is Wed 23 Dec, 11:59 PM IST)

Written 19 Dec. The day tables below keep their original ids; this section sets the order that fits the 6-hour unattended run on the Mac mini with a spare night. Everything already marked done was built in cloud Claude Code sessions on 18 Dec, before Tirion was signed in (see README, Tools used). From here on, build tasks go through Tirion on the Mac mini.

| When | What | Who |
| --- | --- | --- |
| Sat 19 Dec | Mac mini setup session: clone, tests, signing key in `~/.lucubra/` (pull request with `keys/lucubra.pub` only), runner script wrapped in `caffeinate` | Aaryan starts it; Claude on the Mac does the rest |
| Sat 19 Dec | Sign Tirion in on the Mac; import the repo into SonarQube Cloud; `gh secret set SONAR_TOKEN`; model keys as secrets | Aaryan |
| Sat 19 to Sun 20 Dec | Build in Tirion on the Mac: T-002, T-004, T-005, T-013, T-014, T-015, T-016, T-030, T-031 (vexctl and Grype part), T-032, T-033, T-034, T-035, T-036 | Tirion on the Mac |
| Night Sun 20 to Mon 21 | First full unattended run, 6 hours or more, budget capped. If it runs clean, it is the qualifying run (T-038) | Mac mini, nobody touches it |
| Mon 21 Dec | Fix what the run showed; build T-041 (morning report) and T-042 (fixer, rungs 6 and 7) in Tirion | Tirion on the Mac |
| Night Mon 21 to Tue 22 | Spare night: rerun if the first night failed, otherwise a second clean run (T-043) | Mac mini |
| Tue 22 Dec | Flip demo setup (T-040): merge the `_.template` route change in target-app | Tirion on the Mac |
| Night Tue 22 to Wed 23 | Flip night: the run re-proves, flips the statement to affected and ships the fix | Mac mini |
| Wed 23 Dec | T-050 README, T-051 video (record during the day), T-052 gate screenshot, T-053 form and posts, T-054 public only after Aaryan's yes; submit well before 11:59 PM IST | Aaryan and Claude |

Not built through Tirion: T-037 calibration (first to cut), T-051 video, T-053 posts, T-054 visibility.

## Day 0, Fri 18 Dec: skeleton and gate

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-000 | Choose a license (recommendation: Apache-2.0, matches Omega, OSV-Scanner, Grype, vexctl) and add `LICENSE` | none | `LICENSE` exists; README license line updated | done |
| T-001 | Create `package.json` (type module, Node >=22.18), `tsconfig.json` (strict, NodeNext), `vitest.config.ts` (coverage reporter includes `lcov`), `.gitignore`; install deps from REQUIREMENTS section 2 | T-000 | `npm ci --ignore-scripts && npx vitest run` exits 0 with one placeholder test | done |
| T-002 | Copy `docs/templates/github-workflows/sonar.yml` to `.github/workflows/sonar.yml` and `docs/templates/sonar-project.properties` to root; set org and key; add `SONAR_TOKEN` secret (`gh secret set SONAR_TOKEN`) | T-001 | Actions run green; SonarQube Cloud shows the project with a passing gate on `main` | todo |
| T-003 | Omega import check: write `scripts/check-omega-exports.mjs` that imports every name listed in DESIGN section 6 and ARCHITECTURE section 3 from `@future-agi/omega-core` and `@future-agi/omega-memory`, printing missing names | T-001 | Script prints `all present` or a list; record result in docs/VERIFICATION-LOG.md | done |
| T-004 | Tirion check: `tirion doctor --json`, `tirion help` topics for custom agents and hooks; confirm `.tirion/agents/*.md` frontmatter and how to call a named agent headless | none | Findings recorded in VERIFICATION-LOG; agent files in `.tirion/agents/` adjusted if needed | todo |
| T-005 | Create the target app repo `lucubra-target`: small Express or Fastify TypeScript API built with Tirion; pin `lodash@4.17.20` used only via `get`; add one dependency with a reachable vulnerable function and one dev-only vulnerable dependency; record the seeded ground truth in `target-app/GROUND_TRUTH.md` | T-001 | `osv-scanner scan source -r target-app --format json` lists GHSA-35jh-r3h4-6jhm and GHSA-r5fr-rjxr-66jc for lodash plus the other two seeded advisories | todo |
| T-006 | `src/contracts.ts` with the schemas in DESIGN section 2 and `test/contracts.test.ts` | T-001 | Tests pass on valid and invalid fixtures | done |

## Day 1, Sat 19 Dec: one advisory end to end

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-010 | `src/scout/osv.ts`: run OSV-Scanner, parse JSON to `Finding[]` | T-005, T-006 | Fixture test plus live run on target-app | blocked (parser and fixture tests done; the live run waits on T-005 and on a machine that can reach osv.dev) |
| T-011 | `src/scout/kev.ts` and `src/scout/epss.ts`: fetch KEV JSON and EPSS CSV, cache to `.cache/`; `src/triage/rank.ts` orders KEV, EPSS, CVSS | T-010 | Unit test with fixed data orders correctly | done |
| T-012 | `src/triage/fastpath.ts`: dev-only or not-in-bundle gives `component_not_present` | T-010 | Seeded dev-only advisory takes the fast path in a test | done |
| T-013 | `src/oracle/jelly.ts`: build the `--vulnerabilities` JSON from the OSV record plus `patterns`, run Jelly, parse matches | T-010 | lodash template reported not reachable, seeded reachable one reported reachable | todo |
| T-014 | `src/probe/task.ts` and `src/probe/run.ts`: write the task file from `prompts/probe.md`, call Tirion headless with the Prober agent in a worktree, run the probe | T-004, T-010 | Probe file under `probes/<id>/`, result parsed, `session_id` saved | todo |
| T-015 | `.tirion/hooks.json` plus `scripts/hooks/guard-paths.sh`: block writes outside `probes/` during probing | T-004 | A Tirion run that tries to edit `src/` is blocked (exit 2 shown in run log) | todo |
| T-016 | `src/probe/mutate.ts`: Stryker on the call site; check the probe assertion flips | T-014 | Report shows the guard mutant killed by the probe | todo |

## Day 2, Sun 20 Dec: ladder, receipts, promotion

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-020 | `src/audit/merkle.ts`: RFC 9162 MTH, inclusion and consistency proofs; `test/vectors/rfc9162.ts` from transparency-dev/merkle testonly constants | T-001 | All vector tests pass | done |
| T-021 | `src/audit/dsse.ts`: PAE, Ed25519 sign and verify with `node:crypto`; round-trip test with a fixed test key | T-001 | Tests pass; no live key used | done |
| T-022 | `src/audit/statement.ts` and `sth.ts`: in-toto Statement v1 per DESIGN section 4; signed tree heads | T-020, T-021 | Envelope validates; STH verifies | done |
| T-023 | `src/audit/verify.ts` and `bin/lucubra.ts verify` | T-022 | Tampered leaf fails; untouched log passes; consistency between two STHs passes | done |
| T-024 | `src/vex/contract.ts` and `promote.ts`: ground-truth contract and promotion per DESIGN section 6 | T-003, T-013, T-016 | Tests: one oracle never promotes; two same-kind never promotes; probe + jelly + failed refuter promotes | done |
| T-025 | `src/verify/*`: rungs 1 to 5 and 8 | T-006 | Each rung has a passing and a failing fixture | done |

## Day 3, Mon 21 Dec: guardrails, publish, debate, official run

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-030 | `src/budget.ts`, approvals (risk annotations, `unannotatedTools: "ask"`, fail-closed paths) | T-024 | Budget test stops the run; risky path queues | todo |
| T-031 | `src/vex/openvex.ts`: write OpenVEX v0.2.0; `vexctl validate --strict`; `grype dir:target-app --vex vex/lucubra.openvex.json --show-suppressed` | T-024 | vexctl passes; Grype shows the not-affected findings as suppressed | partial |
| T-032 | Webhook trigger with HMAC-SHA256 check (Omega gateway webhook registry, cookbook recipe 62) | T-030 | Bad signature rejected; good one starts a run | todo |
| T-033 | `src/oracle/refuter.ts` and Justifier: Omega society with `assignmentPolicy: "debate"`, prompts from `prompts/justifier.md` and `prompts/refuter.md` | T-024 | Debate transcript saved; disagreement yields `under_investigation` | todo |
| T-034 | `src/oracle/sonar-taint.ts`: SonarQube MCP `search_sonar_issues_in_projects` filtered to taint rules | T-002 | Returns issues or an explicit "none"; result typed as `OracleVerdict` | todo |
| T-035 | `src/night.ts`: wire the durable workflow on `SqliteDurableRunStore` | T-030 to T-034 | `lucubra night --budget-usd 2` finishes on target-app | todo |
| T-036 | `bin/lucubra.ts plug-test` | T-035 | SIGKILL mid-Tirion, restart, no duplicate branch, PR or leaf; consistency proof passes | todo |
| T-037 | Calibration night: VEX-Bench Tirion adapter (`src/evaluate/agents/tirion.py` in a fork, registry entry, Dockerfiles) on about 20 cases, spend cap set | T-004 | `report/calibration.md` with verdict F1 and justification macro-F1 plus Wilson intervals | todo |
| T-038 | Official unattended run, 6 hours or more; do not touch the machine or answer agents | T-035, T-036 | `runs/<date>.jsonl` spans 6 h; screenshot of start and end | todo |

## Day 4, Tue 22 Dec: flip demo and report

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-040 | Flip demo: merge a change in target-app that calls `_.template` from a route; next night re-proves, statement flips to `affected`, Fixer upgrades lodash, `fixed` published, withdrawal leaf present | T-038 | `verify` shows the withdrawal; as-of recall returns the old statement for yesterday | todo |
| T-041 | `src/report/morning.ts` and `page.ts` | T-035 | `report/<date>.md` and `.html` with all PRD F15 sections | todo |
| T-042 | Fixer and verification rungs 6 and 7 (kill survivors, critic) | T-025 | One real fix PR merged through all eight rungs | todo |
| T-043 | Spare night: second unattended run to catch regressions | T-040 | Run log clean | todo |

## Day 5, Wed 23 Dec: ship

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-050 | README final: agents, how to run, every AI tool used, links to SonarQube project and run log | all | Checklist in REQUIREMENTS section 5 satisfied except video and posts | todo |
| T-051 | Demo video, 3 minutes or less (script in docs/DEMO.md) | T-040 | Uploaded, link in README | todo |
| T-052 | SonarQube gate green on `main` | all | Screenshot and link | todo |
| T-053 | Feedback form, star Omega, social posts (Aaryan posts from his own accounts) | T-051 | Done by a person | todo |
| T-054 | Make the repo public (only after Aaryan says yes) | T-050 | `gh repo edit guglxni/lucubra --visibility public --accept-visibility-change-consequences` | todo |

## Stretch (only if every Must is done)

| ID | Task | Status |
| --- | --- | --- |
| T-060 | Learner: Omega dream run builds lessons from refuted claims | todo |
| T-061 | SonarQube write-back of issue status with statement id, after approval | todo |
| T-062 | Hotspot closure desk | todo |
| T-063 | Customer as-of answer letter generator | todo |
| T-064 | Anchor tree-head hash with Sigstore | todo |

## Cut order if short on time

T-062, T-063, T-064, T-060, T-061, T-037 (keep a smaller calibration), T-033 (fall back to Refuter alone).

## Log

<!-- One line per finished task: date, task id, session, one sentence. -->
- 2026-12-18, T-000, claude: added the Apache-2.0 license text from apache.org and updated the README license line.
- 2026-12-18, T-001, claude: package.json, strict NodeNext tsconfig, Vitest with lcov; installed zod, vitest, coverage-v8, typescript, @types/node. Omega, Stryker, Jelly, dependency-cruiser and the MCP SDK get added by the tasks that need them (T-003, T-016, T-013, T-034).
- 2026-12-18, T-006, claude: src/contracts.ts with the DESIGN section 2 schemas plus parseHandOff, idempotencyKey and fixBranch helpers; 12 contract tests on valid and invalid fixtures.
- 2026-12-18, T-020, claude: src/audit/merkle.ts (MTH, PATH, SUBPROOF, RFC 9162 verify algorithms); vectors ported from transparency-dev/merkle v0.0.2 with the Apache-2.0 notice; 12 tests including every size and pair up to 8 and tamper cases.
- 2026-12-18, T-021, claude: src/audit/dsse.ts (PAE, Ed25519 sign and verify, keyid from SPKI DER); tests use a committed test-only key and the PAE example from the DSSE spec.
- 2026-12-18, T-022, claude: statement.ts (in-toto v1, assessment predicate with statementId, not_affected needs justification and evidence, withdrawals name both ids), sth.ts, canonical JSON, and an append-only EvidenceLog that skips duplicate leaves.
- 2026-12-18, T-023, claude: verify.ts runs the six checks from math note 05; `node bin/lucubra.ts verify` exits 0 on a good log and 1 on tamper, rewrite, truncation or a missing withdrawal.
- 2026-12-18, T-010, claude: src/scout/osv.ts parses OSV-Scanner v2 JSON (shape from google/osv-scanner v2.8.0) to Finding[]; fixture tests pass; live run still to do.
- 2026-12-18, T-011, claude: KEV and EPSS loaders with a daily .cache/ file cache, rank.ts orders KEV, EPSS per dollar, severity, plus greedy budget selection with the best-single-item check.
- 2026-12-18, T-012, claude: fastpath.ts gives component_not_present for dev-only or unbundled packages, with lockfile or bundle evidence and no model call.
- 2026-12-18, T-031 (partial), claude: openvex.ts builds and checks v0.2.0 documents (not_affected needs justification, impact statement, evidence and a receipt leaf; affected needs an action statement; statement time is promotion time); vexctl and Grype runs wait on those tools and T-024.
- 2026-12-18, T-025, claude: src/verify has diff policy, hidden probe (and the upgrade variant), suite, changed-line coverage, Stryker score with the guard-mutant check, and the SonarQube gate, plus runLadder that stops at the first failure; each rung has passing and failing fixtures. Live Stryker and Sonar runs come with T-002 and T-042.
- 2026-12-18, T-003, claude: installed @future-agi/omega-core, omega-memory and omega-sdk 1.5.0 (Aaryan's go-ahead); scripts/check-omega-exports.mjs prints all present.
- 2026-12-18, T-024, claude: contract.ts builds lc-vex-v1 with createGroundTruthContract; promote.ts runs verdicts through createRealityHarness, drops stale or wrong-commit verdicts, and also requires a passing execution and static verifier because Omega counts the refuter as a kind. Live verdicts come from T-013 and T-016.
