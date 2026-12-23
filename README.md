# Lucubra

*Lucubra* comes from "lucubrate" (Latin *lucubrare*), to work through the night by lamplight; a lucubration is the careful written work that comes out of that night, which is what the morning report and its signed evidence pack are.

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=guglxni_lucubra&metric=alert_status)](https://sonarcloud.io/summary/overall?id=guglxni_lucubra)

**An overnight exploitability desk.** Every night, every new advisory that touches your dependencies, and every earlier answer whose evidence has gone stale, gets one signed answer by morning:

- a **fix** written by [Tirion](https://github.com/tirioncode/tirion) on its own branch, tested, and left for a person to merge. When Lucubra may open pull requests, the [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/) quality gate judges each one. Lucubra never merges, or
- an **OpenVEX statement** (`not_affected`, `affected` or `under_investigation`) that carries a specific reason, the evidence for that reason (call path, probe test, SonarQube taint result), the time it was assessed, and a signed withdrawal record if it is ever superseded.

The crew runs unattended on [Omega](https://github.com/future-agi/omega) (Future AGI), keeps what it believed and when in bitemporal memory, promotes a claim only when two independent oracles agree, and appends every published answer to a tamper-evident RFC 9162 Merkle log that an auditor verifies offline.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (17 to 23 December 2026, closes Wed 23 Dec 11:59 PM IST).

**[Try it in your browser](https://yellow-bay-01ef3de0f.4.azurestaticapps.net)**: sort the seven alerts from our real unattended night, pull the plug, ask the Telegram bot, and check the signed log yourself. The site's source is in [site/](site/README.md).

**[Play the morning edition](https://yellow-bay-01ef3de0f.4.azurestaticapps.net/morning.html)**: the morning report as a deck of alarm clocks. Snooze or get up, then see what the crew found. It uses real published nights, works on a phone and opens inside Telegram.

**[Watch the demo film](https://youtu.be/w5bd-buveWs)** (3 minutes): Tirion building the project, the crew at work, and the pull-the-plug test.

[![Demo film: 7 alerts, 2 are real](site/public/media/film.jpg)](https://youtu.be/w5bd-buveWs)

![Morning report from the unattended six-hour night: seven alerts, five noise, two real with tested fixes](docs/img/morning-report.png)

> Status: working. The night runs end to end on the seeded target app. It ran unattended for six hours on 23 December: see the [run log](nights/2026-12-22-unattended/runs/2026-12-22.jsonl), the [report](nights/2026-12-22-unattended/report/2026-12-22.md) and [every published night](nights/README.md), including the one that failed. In a [shorter run that evening](nights/README.md), the demo app's code was changed on purpose: the next cycle withdrew three old answers, Tirion caught a path the other checks missed, and SonarQube passed two of its fixes. It has also run on [a project I did not write](nights/README.md#what-to-know-when-reading-them), json-server: 72 of 101 alerts cleared, 29 left undecided. [What is built and what is not yet](#what-is-built-and-what-is-not-yet) lists every part, and [Tools used](#tools-used) says which tool built which files.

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
| [nights/](nights/README.md) | Published runs: logs, signed evidence, VEX feeds and morning reports, with what each run does and does not show |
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
| Scout | Omega durable step | Pulls advisories from OSV-Scanner; ranks them KEV first, then EPSS |
| Triage | Omega durable step | Fast path for dev-only or unshipped packages; idempotency keys |
| Tracer | Omega durable step | Jelly call graph: is the vulnerable function reachable from any entry point |
| Prober | Omega durable step | Generates a Vitest probe that drives every route and watches the vulnerable functions |
| Refuter | Omega durable step | Looks for a call the claim missed; one counterexample blocks it |
| Defender and Challenger | Omega society debate, both Tirion headless and read only | Argue each claim the other checks would clear, for up to two rounds. Both say broken: affected. They still disagree, or one drops a doubt without a reason: a person decides. Every debate is published in `evidence/debates/` |
| Taint | Omega durable step | Asks SonarQube Cloud for taint issues that end in a vulnerable call (only when a project and token are configured) |
| Fixer | Omega durable step, then Tirion headless | Tirion sets the fixed version and writes a regression test on its own branch, with no shell or web access. Lucubra installs, checks that the test fails on the old version, and runs the ladder. Plain npm is the fallback, and the report says when it was used |
| Auditor | Omega durable step | Omega ground-truth promotion, OpenVEX, DSSE signing, Merkle log; closes an old "affected" answer as "fixed" when the scan and the lockfile agree |
| Learner | Omega operational memory and dreaming | Turns refused fixes and debates into short lessons for the next night's prompts. They expire after 14 days, and no lesson can change an answer |
| Merge inbox | Omega permission store | A pull request with a green gate waits here. `lucubra approvals approve <id>` asks for the pull request number at a terminal, checks GitHub and SonarQube again for that exact commit, and merges once. The night never approves |
| Reporter | Omega durable step | Morning report: what needs you, what went wrong, what you could sleep through, spend. Markdown, a web page and a short text version |

## How it runs

```bash
npm ci --ignore-scripts && npm run setup:target   # Lucubra's dependencies, then the seeded target app's

# one cycle now (scans target-app with OSV-Scanner, proves reachability, signs, publishes)
node bin/lucubra.ts night

# the overnight run: cycles every 30 minutes for 6.5 hours, resumable after a kill
node bin/lucubra.ts night --hours 6.5 --interval-min 30 --pull
scripts/lucubra-night.sh                 # the same, wrapped in caffeinate, for the Mac mini

# kill a night with SIGKILL mid-step, restart it, and prove nothing was redone or duplicated
node bin/lucubra.ts plug-test

# offline audit: signatures, inclusion and consistency proofs
node bin/lucubra.ts verify --dir . --key keys/lucubra.pub

# morning report, rebuilt from the night's summary
node bin/lucubra.ts report

# the report on your phone: pair a Telegram bot once, then each night sends itself
node bin/lucubra.ts telegram setup            # --voice adds or changes only the ElevenLabs key
node bin/lucubra.ts telegram send --date 2026-12-22
node bin/lucubra.ts telegram listen

# what did we believe about an advisory at a past moment, and every answer since
node bin/lucubra.ts asof --id GHSA-35jh-r3h4-6jhm --at 2026-12-22T20:00:00Z
node bin/lucubra.ts asof --id GHSA-35jh-r3h4-6jhm --history

# start a night when SonarQube Cloud finishes an analysis (signed webhook, 127.0.0.1 only)
LUCUBRA_WEBHOOK_SECRET=... node bin/lucubra.ts serve --port 8787

# merges that wait for you, and what earlier nights taught the crew
node bin/lucubra.ts approvals list
node bin/lucubra.ts lessons

# scanner noise before and after (a night writes the .grype-view.json file)
grype dir:target-app
grype dir:target-app --vex vex/lucubra.openvex.grype-view.json --show-suppressed
```

The published feed says "not affected" about this app only. Grype 0.124 matches a directory scan on the package itself, so each night also writes a local, unsigned view of the feed for Grype. Do not publish that view: "lodash is not affected" is not true everywhere.

On the seeded target app a night answers: the four lodash advisories are not affected (only `get` is used; Jelly, the probe and the refuter agree), semver's two range ReDoS advisories are affected (a route passes the caller's range to `satisfies`) and each gets an upgrade branch through the ladder, and minimist is not affected because it is dev-only. See [target-app/GROUND_TRUTH.md](target-app/GROUND_TRUTH.md). On 23 December a person merged [#3](https://github.com/guglxni/lucubra/pull/3), so the app on `main` now has the fixed semver and a new night should raise only the five noise alerts. To see all seven again, run `git checkout bbe634a -- target-app && npm run setup:target` in a scratch clone.

### The report on your phone

A night can hand over on Telegram: the same report as the page, with what went wrong in it, and an optional voice note: a spoken summary of about ten seconds, not a reading of the whole report. Create a bot with [@BotFather](https://t.me/BotFather), run `telegram setup`, type the token (it is not shown) and send the bot the six-digit code. After that every online night delivers its own report; `--telegram off` stops it. A second run for the same night edits the message instead of sending another.

`telegram listen` lets you ask about the night: `/needs`, `/wrong`, `/slept`, `/why <advisory>`, `/verify`. The bot answers only the chat you paired and can only read. It cannot merge, run or change anything. `/verify` checks the log with `keys/lucubra.pub`; if that key is elsewhere, pass `--key`. The token stays in `~/.lucubra/telegram.json`, readable by you alone. If Telegram is down, the night still finishes and the run log says the delivery failed.

### What is built and what is not yet

| Part | State |
| --- | --- |
| Scout, triage, fast path, KEV and EPSS ranking | Built; runs live with OSV-Scanner |
| Tracer (Jelly 0.13.0), probe (generated Vitest), static refuter | Built and tested on the target app |
| Probe for a whole server (`src/probe/http.ts`), for projects that are not laid out like the demo app | Built in Claude Code; run live on json-server 0.17.4 on 23 Dec with 3,000 web requests. CommonJS servers only. Risky functions are listed by hand for `lodash`, `semver` and `minimist`; every other advisory stays undecided |
| Defender and Challenger debate (Omega `runSociety`) | Built; run live on 24 Dec, when both agents broke two claims the other checks had cleared ([report](nights/2026-12-23-debate/report/2026-12-23.md)). Runs when Tirion is signed in (`--tirion auto`). A restart reuses the answers it already paid for |
| Lessons between nights (Omega `recordOperationalLesson`, `DreamingEngine`); `lessons` | Built; a real night on 24 Dec recorded five. No later real night has used them yet |
| Merge approval inbox (Omega `PermissionController`); `approvals` | Built; on 24 Dec a real night queued [#10](https://github.com/guglxni/lucubra/pull/10) and [#11](https://github.com/guglxni/lucubra/pull/11). It has not merged a real pull request yet |
| "Fixed" answers after a merge | Built and tested, and tried in a rehearsal. No published night has one yet |
| Omega promotion contract and durable night (`runOmegaDurableTaskEpoch`, `SqliteDurableRunStore`) | Built; plug-test passes |
| OpenVEX feed, signed in-toto statements, Merkle log, verify | Built; vexctl v0.4.4 loads the feed |
| Tirion fixer, ladder rungs 1 to 4 | Built; in short real nights on 23 Dec Tirion wrote both semver upgrades and their tests |
| SonarQube gate on fix pull requests (`--fix pr`) | Built; run live on 23 Dec. Tirion wrote [#2](https://github.com/guglxni/lucubra/pull/2) and [#3](https://github.com/guglxni/lucubra/pull/3), the gate passed both, and Lucubra left the merge to a person, who has since merged #3 |
| SonarQube gate on `main`, read at the start of each night | Built; runs live |
| Belief memory on Omega's `FileMemoryStore`, rebuilt from the signed log; `asof` | Built and tested |
| SonarQube taint oracle | Built; runs live. On the seeded app it has found no taint flow into a vulnerable call, so it answers "unknown" and never counts as proof |
| SonarQube webhook trigger (`serve`) | Built and tested locally with signed requests; plain `node:http`, because the published Omega packages do not export their webhook registry |
| Morning report on Telegram, with a voice note, and a read-only bot (`telegram`) | Built by Tirion, finished in Claude Code. On 23 Dec a finished night was sent to a real phone by hand, text and voice note. The bot's buttons were tried on that phone too. That evening the code change run sent its own report when it ended ([run log](nights/2026-12-23-code-change/runs/2026-12-23.jsonl)) |
| The morning edition, a Telegram Mini App and web page (`site/public/morning.html`) | Built in Claude Code. It shows published nights only, so a new night does not appear in it by itself. `telegram send` and `telegram listen` add its button with `--app <url>`; Tirion wrote that part |
| "Answers that changed" and "Where the crew disagreed" in the report and the bot (`/changed`) | Built by Tirion, finished in Claude Code |
| Stale answers withdrawn when the code changes | Built; run live on 23 Dec, with a risky route added on purpose while the night ran. Three `not_affected` answers were withdrawn and became `affected`. |
| Mutation rung (Stryker) | Built, not wired into the night |
| Critic rung | Not built |

## Tools used

Required by the hackathon: **Tirion** (build tool for the work listed below, and part of the crew at run time), **SonarQube Cloud** (quality gate on `main`), **Omega** (`@future-agi/omega-core` and `@future-agi/omega-memory`; `@future-agi/omega-sdk` is installed but no code uses it).

Other tools and AI tools (the hackathon asks that every one be listed here; add any new one in the same pull request that introduces it):

| Tool | Use | License |
| --- | --- | --- |
| [google/osv-scanner](https://github.com/google/osv-scanner) | Advisory discovery and upgrade plans | Apache-2.0 |
| [cs-au-dk/jelly](https://github.com/cs-au-dk/jelly) | Call-graph reachability for JS/TS (0.13.0, pinned as a dev dependency) | BSD-3-Clause |
| [sverweij/dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | Import-graph reachability, fast path | MIT |
| [openvex/vexctl](https://github.com/openvex/vexctl) | OpenVEX document creation and validation | Apache-2.0 |
| [anchore/grype](https://github.com/anchore/grype) | Downstream scanner that consumes the VEX feed (demo) | Apache-2.0 |
| [stryker-mutator/stryker-js](https://github.com/stryker-mutator/stryker-js) | Mutation score on changed lines; probe validity check | Apache-2.0 |
| [vitest-dev/vitest](https://github.com/vitest-dev/vitest) | Tests and lcov coverage | MIT |
| [colinhacks/zod](https://github.com/colinhacks/zod) | Hand-off contracts between crew roles | MIT |
| [SonarSource/sonarqube-mcp-server](https://github.com/SonarSource/sonarqube-mcp-server) | SonarQube tools for the crew | see repo |
| [steven1518/vex-bench](https://github.com/steven1518/vex-bench) | Calibration night benchmark | MIT |
| [Telegram Bot API](https://core.telegram.org/bots/api) | Delivers the morning report and answers questions about it, called with plain `fetch` | service |
| [HyperFrames](https://github.com/heygen-com/hyperframes) and [GSAP](https://gsap.com) | Demo video only: turns an HTML page into the film | see each project |
| [Blender](https://www.blender.org) 5.3 (Eevee) and [Rapier](https://github.com/dimforge/rapier.js) | Demo video only: the miniature 3D world, written as Python scripts; Rapier works out how the 425 beads bounce | GPL-3.0; Apache-2.0 |
| [Three.js](https://github.com/mrdoob/three.js) and [LYGIA](https://github.com/patriciogonzalezvivo/lygia) | Demo video only: the morning window light behind the proof scenes | MIT; Prosperity 3.0 (non-commercial, with a 30-day trial) |
| [Tone.js](https://github.com/Tonejs/Tone.js) and the [Salamander piano samples](https://github.com/Tonejs/audio) by Alexander Holm | Demo video only: plays the score we wrote for the film | MIT; CC BY 3.0 |
| [LottieFiles motion-design-skill](https://github.com/LottieFiles/motion-design-skill), [iart-ai motion-skills](https://github.com/iart-ai/motion-skills), blender-skills | Demo video only: guides Claude Code followed for timing, easing and 3D lighting | see each project |
| [asciinema](https://github.com/asciinema/asciinema), [agg](https://github.com/asciinema/agg), [FFmpeg](https://ffmpeg.org) | Demo video only: terminal recordings, cutting and sound mix | see each project |
| [ElevenLabs](https://elevenlabs.io) | Demo video: AI voices (stock voices) and sound effects, through its MCP server. Also the website's sound effects. Also reads the optional voice note of the morning report, when you give it a key | service, free plan |
| [Three.js](https://github.com/mrdoob/three.js), [GSAP](https://gsap.com) and [esbuild](https://esbuild.github.io) | Website only (`site/`): the live 3D desk, exported from Blender; scroll motion; bundling | MIT; GSAP standard licence (free); MIT |
| [Gelasio](https://github.com/SorkinType/Gelasio), [Instrument Sans](https://github.com/Instrument/instrument-sans) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) | Website only: fonts | OFL-1.1 |
| [Azure Static Web Apps](https://azure.microsoft.com/products/app-service/static) and its CLI | Website only: hosting | service, free plan |
| Design guides: [taste-skill](https://github.com/Leonxlnx/taste-skill), [impeccable](https://github.com/pbakaus/impeccable), [emilkowalski/skills](https://github.com/emilkowalski/skills) and others from the same list, plus a showcase-motion skill | Website only: rules Claude Code read before designing it. No code taken from them | see each project |
| AI tools | Claude Code built the website in `site/`. Claude (Anthropic) researched and wrote this documentation suite. Tirion was not signed in on any machine before 22 Dec 2026, so the first part of the code was built outside Tirion, in Claude Code cloud sessions: on 18 Dec `src/contracts.ts`, `src/audit/`, `src/scout/`, `src/triage/`, `src/verify/`, `src/vex/`; on 22 Dec `target-app/`, `src/oracle/`, `src/probe/`, `src/tirion/`, `src/fixer/`, `src/night.ts`, `src/report/`, `src/budget.ts`, `src/cli/`, `scripts/` and their tests. From the evening of 22 Dec, Tirion (model: Amazon Ergo 1.0 on Bedrock) built `src/scout/sonar.ts`, `src/oracle/sonar-taint.ts`, `src/trigger/`, `src/memory/beliefs.ts`, the `asof` and `serve` commands, the Grype view, the read-only refuter mode, the probe's self-check, the fixer's follow-up versions and their tests, from written tasks; Claude Code wrote the tasks, reviewed and tested the results, corrected them and merged them. On 23 Dec Tirion also built the path and tool-lookup hardening, the Tirion fixer, the morning report and its Telegram delivery (`src/deliver/`, `src/cli/telegram.ts`), which Claude Code then corrected. Each of those commits names its Tirion session. Counted by `git blame` on 23 Dec, a little over half of the lines in `src/`, `bin/`, `scripts/` and `test/` come from commits built by Tirion, and the rest from Claude Code. At run time Tirion is part of the crew (the refuter and the fixer, through `tirion -p ... --format result-json`) once it is signed in; the model provider is named in the `runs/` logs. | n/a |

## License

Apache-2.0. See [LICENSE](LICENSE).
