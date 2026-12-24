# PLAN

One task per agent session. Pick the first task whose status is `todo` and whose dependencies are `done`. Do only that task. When its acceptance checks pass, change its status to `done`, add one line under "Log" at the bottom, commit, and stop.

Status values: `todo`, `doing` (put your session name after it), `done`, `blocked` (say why), `cut`.

Dates are IST. Deadline: Wed 23 Dec 2026, 11:59 PM.

## Schedule from Tue 22 Dec (IST; close is Wed 23 Dec, 11:59 PM IST)

Rewritten 22 Dec. The earlier dates slipped: Tirion was never signed in on the Mac, so the night pipeline was built in a cloud Claude Code session on 22 Dec (README, Tools used, says so). Tonight is the only night left for the qualifying run.

| When | What | Who |
| --- | --- | --- |
| Tue 22 Dec, before midnight | On the Mac: pull main, `npm ci`, `npm run setup:target`, merge PR #1 (public key), sign Tirion in, one test cycle with `node bin/lucubra.ts night`, then load the 1 AM LaunchAgent | Aaryan |
| Night Tue 22 to Wed 23, 1:00 to 7:30 AM IST | Qualifying run: `scripts/lucubra-night.sh` (6.5 hours, a cycle every 30 minutes); nobody touches the Mac (T-038) | Mac mini |
| Wed 23 Dec, morning | Check `runs/2026-12-22.jsonl` spans 6 hours, read `report/2026-12-22.md`, run `lucubra verify`, push the evidence, VEX feed, run log and report | Aaryan |
| Wed 23 Dec, day | Flip demo (T-040): add a `_.template` route to target-app, commit, run one cycle; record the demo video (T-051); SonarQube gate screenshot (T-052); README final (T-050) | Aaryan, with Claude |
| Wed 23 Dec, by 11:59 PM IST | Submit; feedback form and posts (T-053); make the repo public only after Aaryan's yes (T-054) | Aaryan |

There is no spare night. If tonight's run breaks, the fallback is to restart it at once: the night resumes from Omega's journal, and the run log counts from the night's first start.

## Day 0, Fri 18 Dec: skeleton and gate

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-000 | Choose a license (recommendation: Apache-2.0, matches Omega, OSV-Scanner, Grype, vexctl) and add `LICENSE` | none | `LICENSE` exists; README license line updated | done |
| T-001 | Create `package.json` (type module, Node >=22.18), `tsconfig.json` (strict, NodeNext), `vitest.config.ts` (coverage reporter includes `lcov`), `.gitignore`; install deps from REQUIREMENTS section 2 | T-000 | `npm ci --ignore-scripts && npx vitest run` exits 0 with one placeholder test | done |
| T-002 | Copy `docs/templates/github-workflows/sonar.yml` to `.github/workflows/sonar.yml` and `docs/templates/sonar-project.properties` to root; set org and key; add `SONAR_TOKEN` secret (`gh secret set SONAR_TOKEN`) | T-001 | Actions run green; SonarQube Cloud shows the project with a passing gate on `main` | todo |
| T-003 | Omega import check: write `scripts/check-omega-exports.mjs` that imports every name listed in DESIGN section 6 and ARCHITECTURE section 3 from `@future-agi/omega-core` and `@future-agi/omega-memory`, printing missing names | T-001 | Script prints `all present` or a list; record result in docs/VERIFICATION-LOG.md | done |
| T-004 | Tirion check: `tirion doctor --json`, `tirion help` topics for custom agents and hooks; confirm `.tirion/agents/*.md` frontmatter and how to call a named agent headless | none | Findings recorded in VERIFICATION-LOG; agent files in `.tirion/agents/` adjusted if needed | todo |
| T-005 | Create the target app repo `lucubra-target`: small Express or Fastify TypeScript API built with Tirion; pin `lodash@4.17.20` used only via `get`; add one dependency with a reachable vulnerable function and one dev-only vulnerable dependency; record the seeded ground truth in `target-app/GROUND_TRUTH.md` | T-001 | `osv-scanner scan source -r target-app --format json` lists GHSA-35jh-r3h4-6jhm and GHSA-r5fr-rjxr-66jc for lodash plus the other two seeded advisories | done (in this repo as `target-app/`, not a separate repo; built outside Tirion) |
| T-006 | `src/contracts.ts` with the schemas in DESIGN section 2 and `test/contracts.test.ts` | T-001 | Tests pass on valid and invalid fixtures | done |

## Day 1, Sat 19 Dec: one advisory end to end

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-010 | `src/scout/osv.ts`: run OSV-Scanner, parse JSON to `Finding[]` | T-005, T-006 | Fixture test plus live run on target-app | blocked (parser and fixture tests done; the live run waits on T-005 and on a machine that can reach osv.dev) |
| T-011 | `src/scout/kev.ts` and `src/scout/epss.ts`: fetch KEV JSON and EPSS CSV, cache to `.cache/`; `src/triage/rank.ts` orders KEV, EPSS, CVSS | T-010 | Unit test with fixed data orders correctly | done |
| T-012 | `src/triage/fastpath.ts`: dev-only or not-in-bundle gives `component_not_present` | T-010 | Seeded dev-only advisory takes the fast path in a test | done |
| T-013 | `src/oracle/jelly.ts`: build the `--vulnerabilities` JSON from the OSV record plus `patterns`, run Jelly, parse matches | T-010 | lodash template reported not reachable, seeded reachable one reported reachable | done |
| T-014 | `src/probe/task.ts` and `src/probe/run.ts`: write the task file from `prompts/probe.md`, call Tirion headless with the Prober agent in a worktree, run the probe | T-004, T-010 | Probe file under `probes/<id>/`, result parsed, `session_id` saved | done (deterministic generated probe; Tirion-written probes not built) |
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
| T-030 | `src/budget.ts`, approvals (risk annotations, `unannotatedTools: "ask"`, fail-closed paths) | T-024 | Budget test stops the run; risky path queues | partial (spend ledger; approvals and risk annotations not built) |
| T-031 | `src/vex/openvex.ts`: write OpenVEX v0.2.0; `vexctl merge` round trip (v0.4.4 has no `validate`); `grype dir:target-app --vex vex/lucubra.openvex.json --show-suppressed` | T-024 | vexctl passes; Grype shows the not-affected findings as suppressed | done (vexctl v0.4.4 round trip; the Grype run happens on the Mac) |
| T-032 | Webhook trigger with HMAC-SHA256 check (Omega gateway webhook registry, cookbook recipe 62) | T-030 | Bad signature rejected; good one starts a run | done (own `node:http` server; Omega registry not exported) |
| T-033 | `src/oracle/refuter.ts` and Justifier: Omega society with `assignmentPolicy: "debate"`, prompts from `prompts/justifier.md` and `prompts/refuter.md` | T-024 | Debate transcript saved; disagreement yields `under_investigation` | partial (static refuter plus Tirion refuter; the Omega debate society not built) |
| T-034 | `src/oracle/sonar-taint.ts`: SonarQube MCP `search_sonar_issues_in_projects` filtered to taint rules | T-002 | Returns issues or an explicit "none"; result typed as `OracleVerdict` | partial (Web API client, tested on recorded responses; no live project yet) |
| T-035 | `src/night.ts`: wire the durable workflow on `SqliteDurableRunStore` | T-030 to T-034 | `lucubra night --budget-usd 2` finishes on target-app | done |
| T-036 | `bin/lucubra.ts plug-test` | T-035 | SIGKILL mid-Tirion, restart, no duplicate branch, PR or leaf; consistency proof passes | done |
| T-037 | Calibration night: VEX-Bench Tirion adapter (`src/evaluate/agents/tirion.py` in a fork, registry entry, Dockerfiles) on about 20 cases, spend cap set | T-004 | `report/calibration.md` with verdict F1 and justification macro-F1 plus Wilson intervals | todo |
| T-038 | Official unattended run, 6 hours or more; do not touch the machine or answer agents | T-035, T-036 | `runs/<date>.jsonl` spans 6 h; screenshot of start and end | done |

## Day 4, Tue 22 Dec: flip demo and report

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-040 | Flip demo: merge a change in target-app that calls `_.template` from a route; next night re-proves, statement flips to `affected`, Fixer upgrades lodash, `fixed` published, withdrawal leaf present | T-038 | `verify` shows the withdrawal; as-of recall returns the old statement for yesterday | partial (flip, withdrawals and Tirion's lodash upgrades ran live on 23 Dec; `fixed` is not published) |
| T-041 | `src/report/morning.ts` and `page.ts` | T-035 | `report/<date>.md` and `.html` with all PRD F15 sections | done |
| T-042 | Fixer and verification rungs 6 and 7 (kill survivors, critic) | T-025 | One real fix PR merged through all eight rungs | partial (upgrade fixer through rungs 1 to 4; Tirion fixer, rungs 6 and 7 not built) |
| T-043 | Spare night: second unattended run to catch regressions | T-040 | Run log clean | todo |

## Day 5, Wed 23 Dec: ship

| ID | Task | Depends | Acceptance | Status |
| --- | --- | --- | --- | --- |
| T-050 | README final: agents, how to run, every AI tool used, links to SonarQube project and run log | all | Checklist in REQUIREMENTS section 5 satisfied except video and posts | todo |
| T-051 | Demo video, 3 minutes or less (script in docs/DEMO.md) | T-040 | Uploaded, link in README | done |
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
- 2026-12-22, T-005, claude: seeded target app in `target-app/` (lodash 4.17.20 via get only, semver 7.5.1 reached from a route, minimist 1.2.5 dev-only) with GROUND_TRUTH.md.
- 2026-12-22, T-013, claude: Jelly 0.13.0 tracer; checked that `call <lodash>.template` matches both `_.template` and a named import (open check 8).
- 2026-12-22, T-014, claude: generated Vitest probe wraps the vulnerable entry points and drives every route with values from the app's own literals; finds semver.satisfies, never lodash.template.
- 2026-12-22, T-033 (partial), claude: static refuter (named imports, property and dynamic access, re-exports) and a Tirion refuter that parses `{refuted, counterexample, checked}`.
- 2026-12-22, T-035 and T-036, claude: `lucubra night` on runOmegaDurableTaskEpoch with one SqliteDurableRunStore record per night; plug-test kills it inside the record step and the restart replays finished steps, takes over the killed one, and writes no duplicate leaf.
- 2026-12-22, T-031, T-041, T-042 (partial), claude: VEX feed with vexctl round trip, morning report (md and html), upgrade fixer on lc/<id>/<sha7> through rungs 1 to 4. All of this was built outside Tirion, in a cloud Claude Code session.
- 2026-12-22, T-042 (fix), claude: runOsvScanner passes --no-ignore, so the repro rung can scan fix worktrees under the git-ignored wt/ folder; before this every live upgrade was refused at repro.
- 2026-12-22, T-034, tirion (reviewed by claude): SonarQube issue intake and a taint oracle that only says reachable when the tainted line calls a curated entry point; wired into the night as an optional step that a SonarQube outage cannot fail. Tested on recorded responses, not yet on a live project.
- 2026-12-22, T-032, tirion (reviewed by claude): signed SonarQube webhook on node:http and `lucubra serve`, one run at a time with one queued; the published Omega packages do not export their webhook registry.
- 2026-12-22, memory, tirion (reviewed by claude): belief index on Omega FileMemoryStore, rebuilt from the signed log each cycle, and `lucubra asof`.
- 2026-12-22, fixes, tirion (reviewed by claude): Grype gets a local scan view, because it matches a dir scan on the package purl only; the Tirion refuter runs read only; GHSA-xxjr-mmjv-4gpg and GHSA-rfgr-cjwv-66j6 have curated entry points.
- 2026-12-22, T-014 (fix), tirion (reviewed by claude): the probe never saw calls on a package whose default export is a function, so every earlier lodash "not reached" was empty evidence. It now wraps the real module in place and must prove it can see every entry point, or the answer is unknown. Tirion's refuter found this in a rehearsal, with a template injection path that Jelly and the static refuter miss.
- 2026-12-22, T-042 (fix), tirion (reviewed by claude): when a fixed version carries a newer advisory on the same package, the fixer follows it to that advisory's fix (at most three versions, same major), then runs the whole ladder.
- 2026-12-22, T-002, claude: SonarQube Cloud project guglxni_lucubra, CI scan with lcov coverage, automatic analysis off.
- 2026-12-22, T-052 (first scan), tirion (reviewed by claude): checked night labels before they reach file names, passed child arguments as --name=value, gave sorts an explicit order and made seven regexes linear (same result as before on 6,001 source files). Open on purpose: PATH lookups of git, gh, npx and osv-scanner, and CLI commands that open a path the operator typed.
- 2026-12-23, night of 22 Dec (failed cycles), claude: the 1 AM run failed at the fix step in every cycle, because the git commit there asked for the operator's SSH signing passphrase. Fixer commits no longer use the operator's key, one broken upgrade no longer costs the night its report, and tests ignore the developer's git settings. Second run started from a clean clone.
- 2026-12-23, T-002, tirion and claude: main went red on SonarQube (new security rating C). Paths from the command line are confined, tools come from fixed folders, slow patterns are gone (built by Tirion). SonarQube automatic analysis replaces the GitHub Actions scan, which cannot run on this account; the probe also works when its folder is behind a symlink.
- 2026-12-23, T-042 and morning report, tirion and claude: Tirion now writes each upgrade and its regression test, with edits limited to its worktree and no shell or web access. A test that also passes on the vulnerable version goes back to Tirion once. npm is the fallback, and the report says when it was used. Checked in short local nights; SonarQube has not judged a fix branch yet, because none was pushed.
- 2026-12-23, T-042 (live pull requests), claude: a short night with `--fix pr` had Tirion write both semver upgrades and open pull requests 2 and 3; the SonarQube gate passed both with no open issues, and nothing was merged. One of the two tests first proved nothing and went back to Tirion once.
- 2026-12-23, T-038, claude: the unattended run lasted 6 h 0 min 1 s with no failed cycles; the first cycle did the work and the rest found nothing new. Published with the failed first try and the pull request night in `nights/`, each log verified. The first try is not counted as unattended, because a person unlocked an SSH key while it ran. No start and end screenshots were taken; the log is the record. Reports now show what a failed command said instead of the command line.
- 2026-12-23, demo video, claude and tirion: made the video from real recordings (a Tirion session, a full night, a `kill -9` and restart), with an AI voice. The Tirion session it shows fixed our own report: every recorded cycle now gets its own mark on the timeline.
- 2026-12-23, morning report on Telegram, tirion and claude: Tirion built the delivery, the read-only bot and the voice note in two sessions; Claude Code reviewed it and fixed the hidden prompt, which had taken stray keys for an ElevenLabs key. The voice note is now a summary of at most 220 characters on the half-price `eleven_v4_turbo` model. A finished night was sent to a real phone; sending at the end of a night is covered by tests only.
- 2026-12-23, bot check and seeded fixture, claude: the bot had called a log it could not check a failed log; it now says NOT CHECKED, and `listen` takes `--key`. A person merged pull request 3, which fixed the demo app and broke three tests that used it as the vulnerable example; they now use a pinned copy with the same assertions.
- 2026-12-23, Telegram in the film and posts, claude: the demo film now shows the bot answering `/why` and `/verify` with its real replies for the unattended night. The film is still under 3 minutes; two spoken "sped up" lines went, their on-screen labels stayed.
- 2026-12-23, website, claude: built and hosted https://yellow-bay-01ef3de0f.4.azurestaticapps.net (source in `site/`). It uses the published unattended night: the real alerts, the bot's real replies, and a log check that runs in the browser with real signatures. The "pull the plug" part is a labelled replay.
- 2026-12-23, demo film online, claude: the film is public at https://youtu.be/w5bd-buveWs and linked from the README and the website.
- 2026-12-23, code change run, claude: ran a short night with Tirion and SonarQube on and merged a risky route on purpose part-way (#4). The next cycle withdrew three answers, Tirion caught one path the other checks missed, and it opened #5 and #6. The tests now build the seeded app without that route. Published in `nights/`.
- 2026-12-23, morning edition, tirion and claude: the report and the bot now show answers that changed and checks that disagreed (Tirion). A new page, `site/public/morning.html`, plays a published night as a deck of alarm clocks, in a browser or as a Telegram Mini App (Claude Code).
- 2026-12-23, T-044 (outside project), claude: a new probe starts a project's own server, watches the vulnerable functions and sends it web requests. Ran the night on json-server 0.17.4: 72 of 101 alerts cleared, 29 undecided. The first try exposed two bugs, now fixed with tests: the refuter took `argv._[0]` for lodash, and versions of one package shared evidence. Published in `nights/`.
- 2026-12-24, T-033 and more Omega, tirion and claude: Tirion built four modules (a Defender and Challenger debate on Omega's society runtime, lessons between nights, a merge inbox, "fixed" answers) and their display. Claude Code reviewed them, fixed two ways a debate could clear a claim after an unanswered doubt, and wired them into the night. The old single Tirion refuter is gone. A real debate on two lodash claims broke both; running the named inputs reached the vulnerable functions.
- 2026-12-24, debate night, claude: ran a 75-minute real night with the debate, lessons and merge inbox on. Both agents broke two claims the other checks had cleared, five lessons were recorded, and #10 and #11 wait for approval. A night now reinstalls packages after it pulls a merge, and the report lists a waiting pull request once. Published in `nights/`.
