# PROPOSAL: Lucubra, the overnight exploitability desk

Hackathon: [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift), 17 to 23 Dec 2026. Challenge: build a small team of AI agents that handles a repetitive developer chore overnight, with output that holds up in the morning. Build with Tirion, run on Omega, gate with SonarQube Cloud.

## 1. The chore

Every morning a security or platform engineer opens a pile of Dependabot, `npm audit` and scanner alerts. Most flag a vulnerable version that the application never calls. The engineer has two bad choices: upgrade everything (risky, slow) or dismiss alerts by hand with no record of why. Customers and auditors then ask "were you affected by CVE-X, and how do you know?", and nobody can answer with evidence.

Call-graph checks alone remove most of this noise: the Jelly authors report 81% fewer false positives than `npm audit` with no false negatives in their experiments ([Nielsen, Torp, Møller, ISSTA 2021](https://cs.au.dk/~amoeller/papers/jam)).

## 2. What Lucubra does each night

For each advisory that touches the lockfile, and each stored statement whose evidence is stale:

1. **Wake.** A nightly schedule and an HMAC-signed SonarQube webhook start one durable Omega run.
2. **Fast path.** Dev-only or unshipped packages get `component_not_present`, with the lockfile and the production bundle listing as evidence (about one in five vulnerable dependencies is never deployed, [Pashchenko et al., ESEM 2018](https://arxiv.org/pdf/1808.09753)).
3. **Trace.** A Jelly call graph asks whether any public entry point reaches the vulnerable function; the call path becomes evidence.
4. **Probe.** Tirion writes a probe test that drives input from a public entry point to the vulnerable call, with a spy on it, starting from the fix commit's own test or the advisory's proof of concept ([Test Mimicry, ISSTA 2022](https://conf.researchr.org/details/issta-2022/issta-2022-technical-papers/41/Test-Mimicry-to-Assess-the-Exploitability-of-Library-Vulnerabilities); [VESTA](https://www.arxiv.org/abs/2312.09564)).
5. **Check independently.** Four oracles report: the call graph, the probe, SonarQube taint analysis, and a Refuter agent whose only job is to break a not-affected claim. A Justifier and the Refuter debate the *reason*, not only the verdict, which is the step agents get wrong most often ([VEX-Bench](https://arxiv.org/abs/2609.08040v1)).
6. **Decide and promote.** An Omega ground-truth contract (quorum of two independent oracles of distinct kinds, one refuter must fail to refute, freshness budget) decides whether a claim becomes `durable`. Only durable statements are published.
7. **Act.** Affected with a fixed version: Tirion upgrades and repairs, the verification ladder runs, the probe becomes the regression test, and the PR merges only on a green SonarQube gate (`fixed`). Affected with no fix: Tirion writes an inline guard, the statement carries an `action_statement`, queued for approval. Disagreement: `under_investigation`, with one question in the morning report.
8. **Publish.** OpenVEX statements and fix receipts are signed as DSSE in-toto attestations and appended to an RFC 9162 Merkle log. Grype and other scanners that read OpenVEX drop the noise downstream.
9. **Re-prove.** A merge that changes reachability, or a statement past its freshness budget, triggers re-proof. A changed answer supersedes the old statement in bitemporal memory and in the log; nothing is deleted.
10. **Report.** One morning page: new statements with reasons and evidence links, statements re-proved, withdrawals, disagreements with upstream advisories, KEV items, calibration score and spend.

## 3. Why it is new

On 18 December 2026 a GitHub search found about 140 public repos for this event: about 50 SonarQube fix crews, 30 flaky-test crews, 15 merge reviewers, 11 dependency crews, 6 mutation crews. Several already keep hash-chained logs. None mention VEX, exploitability or reachability (details in [docs/FIELD.md](docs/FIELD.md)).

| Claim | Evidence |
| --- | --- |
| Reasons are the gap | SUSE gives no reason on 8.8 million not-affected statements; suppliers disagree on 9.2% to 28.9% of comparable cases; Red Hat deleted 281,259 VEX files without a withdrawal record ([Nair, preprint, Dec 2026](https://arxiv.org/pdf/2612.06042)) |
| Agents get the verdict right more often than the reason | Best agents reach about 80% F1 on vulnerable or not; only one of nine models passes 70% macro-F1 on the justification ([Shi et al., VEX-Bench](https://arxiv.org/abs/2609.08040v1)) |
| Trust is the other gap | "Trust is currently based on where the file is hosted rather than cryptographic proof" ([OpenSSF VEX report](https://openssf.org/blog/2026/01/08/signal-in-the-noise-an-industry-wide-perspective-on-the-state-of-vex/)) |
| No Tirion number exists | VEX-Bench ships Claude Code, Codex and OpenCode adapters only; a Tirion calibration score is new |

**The one testable claim:** every `not_affected` statement Lucubra publishes carries (a) a specific justification, (b) evidence for it, (c) its assessment time kept apart from document time, and (d) a signed withdrawal record if superseded. These are the four fixes Nair asks suppliers to make; the desk makes them by default.

## 4. How it maps to the judging

| Line or prize | Points or prize | Feature that earns it |
| --- | --- | --- |
| Use of Tirion and SonarQube | 25 | Six custom Tirion agents run headless with `result-json`; PreToolUse hooks block writes outside the probe folder and to oracle files; SonarQube taint flows feed the Justifier; issue and hotspot statuses written back through the SonarQube MCP server after approval; green gate on `main` |
| Use of Omega | 25 | Bitemporal statements with supersession, ground-truth contract with quorum and refuter, debate society, durable run that survives `kill -9`, spend budget, approvals, webhook trigger, tracing, sleep-time consolidation of lessons |
| Tools work together | 20 (tie-break) | SonarQube webhook starts an Omega run; Omega hands Tirion one bounded job; SonarQube re-analysis becomes the receipt that decides promotion; Omega writes the verdict back into SonarQube |
| Would a real team leave it running | 20 | KEV-first then EPSS queue under a nightly budget, nightly re-proof, approvals for risky paths, CRA dates, Grype reads the feed |
| Demo video | 10 | Grype count before and after the feed; pull the plug mid-probe and resume; the next night a merge makes `lodash.template` reachable and the statement flips, withdrawal in the log |
| Best use of both | $1,500 | The work-together loop |
| Best use of Tirion | $1,000 | Tirion as a fourth VEX-Bench harness on the calibration night, plus hooks and custom agents |
| Best use of Omega | $1,000 | Memory as the product: as-of recall answers what customers were told on any date |
| Best Morning Report | AirPods 5 each | One page a night built on Nair's four fixes |
| Best social post | Keychron keyboard | "Not affected, says who? Our agents attach the proof" clip on your own X and LinkedIn, tagging Sonar, Future AGI and WeMakeDevs |
| Bonus draw | Apple HomeView | Star the Omega repo from the registered account |

## 5. Who pays

The buyer is the security or platform lead at a company that ships software to enterprise or EU customers. Since 11 September 2026 the EU Cyber Resilience Act requires manufacturers to report actively exploited vulnerabilities with an early warning within 24 hours ([European Commission](https://digital-strategy.ec.europa.eu/en/policies/cra-reporting)). CISA publishes minimum elements for a VEX document ([CISA](https://cisa.gov/news-events/alerts/2023/04/21/cisa-releases-two-sbom-documents)), and scanners such as Grype already filter results with OpenVEX, so a trustworthy feed has somewhere to go on day one. Fix receipts map to SOC 2 change management (CC8.1 in the [AICPA Trust Services Criteria](https://www.aicpa-cima.com/resources/article/2017-trust-services-criteria-with-revised-points-of-focus-2022)); read the AICPA PDF before labelling fields. Pricing per repository per month is an assumption to test, not a researched figure.

## 6. Scope for six days

One language (TypeScript/Node), one target repo, one Ed25519 signing key, one crew. Cut list if time runs short: hotspot closure desk, customer answer letters, Sigstore anchoring. Core that must ship: probe, oracles, promotion, publish, log, verify, report, plug test, 6-hour run.
