# Lucubra

*Lucubra* comes from "lucubrate" (Latin *lucubrare*), to work through the night by lamplight; a lucubration is the careful written work that comes out of that night, which is what the morning report and its signed evidence pack are.

**An overnight exploitability desk.** Every night, every new advisory that touches your dependencies, and every earlier answer whose evidence has gone stale, gets one signed answer by morning:

- a **fix** merged through [Tirion](https://github.com/tirioncode/tirion) and a green [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/) quality gate (OpenVEX status `fixed`), or
- an **OpenVEX statement** (`not_affected`, `affected` or `under_investigation`) that carries a specific reason, the evidence for that reason (call path, probe test, SonarQube taint result), the time it was assessed, and a signed withdrawal record if it is ever superseded.

The crew runs unattended on [Omega](https://github.com/future-agi/omega) (Future AGI), keeps what it believed and when in bitemporal memory, promotes a claim only when two independent oracles agree, and appends every published answer to a tamper-evident RFC 9162 Merkle log that an auditor verifies offline.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (17 to 23 December 2026, closes Wed 23 Dec 11:59 PM IST).

> Status: documentation suite only. Code is built task by task with Tirion from [PLAN.md](PLAN.md).

---

## Why this exists

| Today | With Lucubra |
| --- | --- |
| Scanners flag every vulnerable version in the lockfile, reachable or not. | Each flag gets an answer: fixed, or not affected with proof. |
| SUSE gives no reason on any of its 8.8 million `not_affected` statements; about 23.4% of Red Hat's not-affected CVEs give a specific one ([Nair, preprint](https://arxiv.org/pdf/2612.06042)). | Every `not_affected` statement carries a justification, an evidence list, the assessment time and a signed withdrawal path. |
| Trust in a VEX file rests on where it is hosted ([OpenSSF, Jan 2026](https://openssf.org/blog/2026/01/08/signal-in-the-noise-an-industry-wide-perspective-on-the-state-of-vex/)). | Trust rests on DSSE signatures and Merkle consistency proofs. |
| A not-affected answer silently goes stale when someone calls the vulnerable function. | Nightly re-proof: a code change closes the old validity interval and the statement is superseded, with both receipts kept. |

## The documentation suite

Read in this order if you are a person. AI coding agents start at [AGENTS.md](AGENTS.md).

| File | What it holds |
| --- | --- |
| [PROPOSAL.md](PROPOSAL.md) | The pitch: problem, solution, novelty against ~140 other entries, scoring map |
| [PRD.md](PRD.md) | Product requirements: users, jobs, features, success metrics, non-goals |
| [REQUIREMENTS.md](REQUIREMENTS.md) | Numbered functional, non-functional and hackathon-compliance requirements |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, data flow, crew, oracles, durability, evidence log, diagrams |
| [DESIGN.md](DESIGN.md) | Module-level design: contracts, statement schema, state machines, file layout |
| [PLAN.md](PLAN.md) | Ordered task list, one task per agent session, with acceptance checks |
| [AGENTS.md](AGENTS.md) | Rules for any AI coding agent working in this repo (Tirion reads it automatically) |
| [CLAUDE.md](CLAUDE.md) | Pointer for Claude Code and other agents that read CLAUDE.md |
| [docs/SETUP.md](docs/SETUP.md) | Machine setup with `gh` CLI, installs, secrets, SonarQube Cloud, MCP |
| [docs/REPOS.md](docs/REPOS.md) | Every external repo with a verified link, license, `gh` clone command and integration steps |
| [docs/RESEARCH.md](docs/RESEARCH.md) | Every paper and spec, verified link, finding, and the part of the crew it shapes |
| [docs/math/](docs/math/README.md) | The math: reachability, oracle fusion, temporal validity, prioritisation, Merkle proofs, verification ladder, evaluation |
| [docs/HACKATHON.md](docs/HACKATHON.md) | Rules, judging lines, prizes and the submission checklist |
| [docs/DEMO.md](docs/DEMO.md) | The 3-minute demo script and the pull-the-plug test |
| [docs/FIELD.md](docs/FIELD.md) | What the other Night Shift entries build and how Lucubra differs |
| [docs/VERIFICATION-LOG.md](docs/VERIFICATION-LOG.md) | What was checked against the live source on 18 Dec 2026, and what is still open |
| [.agents/skills/](.agents/skills/) | Task skills for Tirion (and Claude Code via `.claude/skills`) |
| [.tirion/agents/](.tirion/agents/) | Custom Tirion agent definitions: Prober, Tracer, Justifier, Refuter, Fixer, Critic |
| [prompts/](prompts/) | Task-file templates the Omega crew hands to headless Tirion |

## Crew

| Agent | Runs as | Job |
| --- | --- | --- |
| Scout | Omega step | Pulls advisories from OSV-Scanner and issues from SonarQube; orders the queue KEV first, then EPSS per dollar |
| Triage | Omega step | Fast path for dev-only or unshipped packages; idempotency keys; approval policy |
| Tracer | Omega step plus Tirion (`.tirion/agents/tracer.md`) | Jelly call graph: is the vulnerable function reachable from any entry point |
| Prober | Tirion headless (`prober.md`) | Writes a probe test that drives every route toward the vulnerable call, checked by mutation |
| Justifier and Refuter | Tirion read-only, Omega debate society | Argue the reason; the Refuter tries to break every not-affected claim |
| Fixer and Mitigator | Tirion headless (`fixer.md`) | Upgrade or guard in an isolated worktree when the code is affected |
| Verifier | Omega step plus Tirion Critic | Eight-rung ladder ending in a green SonarQube gate and a merge |
| Auditor | Omega step | Promotion through the ground-truth contract, OpenVEX, DSSE signing, Merkle log |
| Reporter | Omega step | Morning report: statements, re-proofs, withdrawals, questions, spend |
| Learner | Omega dream job | Turns refuted claims and failed fixes into lessons for the next night |

## How it runs (target)

```bash
# one night, unattended, logged to runs/
node bin/lucubra.ts night --run-store .omega/runs.sqlite --budget-usd 8

# kill it mid-probe, start it again, and prove nothing was redone or rewritten
node bin/lucubra.ts plug-test

# offline audit: signatures, inclusion and consistency proofs
node bin/lucubra.ts verify --log evidence/ --pubkey keys/lucubra.pub

# scanner noise before and after the feed
grype dir:target-app --vex vex/lucubra.openvex.json --show-suppressed
```

## Tools used

Required by the hackathon: **Tirion** (main build tool), **SonarQube Cloud** (quality gate on `main`), **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`).

Other tools and AI tools (the hackathon asks that every one be listed here; add any new one in the same pull request that introduces it):

| Tool | Use | License |
| --- | --- | --- |
| [google/osv-scanner](https://github.com/google/osv-scanner) | Advisory discovery and upgrade plans | Apache-2.0 |
| [cs-au-dk/jelly](https://github.com/cs-au-dk/jelly) | Call-graph reachability for JS/TS | BSD-3-Clause |
| [sverweij/dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | Import-graph reachability, fast path | MIT |
| [openvex/vexctl](https://github.com/openvex/vexctl) | OpenVEX document creation and validation | Apache-2.0 |
| [anchore/grype](https://github.com/anchore/grype) | Downstream scanner that consumes the VEX feed (demo) | Apache-2.0 |
| [stryker-mutator/stryker-js](https://github.com/stryker-mutator/stryker-js) | Mutation score on changed lines; probe validity check | Apache-2.0 |
| [vitest-dev/vitest](https://github.com/vitest-dev/vitest) | Tests and lcov coverage | MIT |
| [colinhacks/zod](https://github.com/colinhacks/zod) | Hand-off contracts between crew roles | MIT |
| [SonarSource/sonarqube-mcp-server](https://github.com/SonarSource/sonarqube-mcp-server) | SonarQube tools for the crew | see repo |
| [SonarSource/sonarqube-scan-action](https://github.com/SonarSource/sonarqube-scan-action) | CI analysis with coverage | LGPL-3.0 |
| [steven1518/vex-bench](https://github.com/steven1518/vex-bench) | Calibration night benchmark | MIT |
| AI tools | Tirion with the model provider named in `runs/` logs. Claude (Anthropic) researched and wrote this documentation suite, and Claude Code cloud sessions built the first modules on 18 Dec 2026, before Tirion was signed in: `src/contracts.ts`, `src/audit/`, `src/scout/`, `src/triage/`, `src/verify/`, `src/vex/` and their tests. Later features are built in Tirion sessions. | n/a |

## License

Apache-2.0. See [LICENSE](LICENSE).
