# HACKATHON

Facts from the [Night Shift page](https://www.wemakedevs.org/hackathons/nightshift) and resources page, read 18 Dec 2026. If the page changes, the page wins.

## The brief

Build a small team of AI agents that handles a repetitive developer chore overnight. Build it with Tirion, run it on Omega, keep the code clean with SonarQube Cloud.

## Hard requirements

| Requirement | How Lucubra meets it | PLAN task |
| --- | --- | --- |
| Public GitHub repo, started during the hackathon | `guglxni/lucubra`, first commit 18 Dec 2026; made public at submission | T-054 |
| README explains the agents, how to run, and lists other AI tools used | README sections "Crew", "How to run", "Tools" | T-050 |
| SonarQube Cloud project link, gate passing on `main` | `.github/workflows/sonar.yml` | T-002, T-052 |
| Run log of 6 hours or more, unattended, in a row (answering an agent counts as touching it) | `runs/<date>.jsonl` from the official night | T-038 |
| Demo video, 3 minutes or less: Tirion building, agents at work, pull-the-plug test | Script in [DEMO.md](DEMO.md) | T-051 |
| Feedback form | Submitted by a person | T-053 |
| Tirion is the main build tool | All features built in Tirion sessions; Tirion also runs as six headless agents | all |
| Omega packages from `@future-agi/omega-core`, `-sdk`, `-memory`, never `@omega/*` | REQUIREMENTS section 2 | T-001 |
| Node 22.18 or newer | `engines` in package.json | T-001 |
| Team of up to 4, all registered; no employer code | Team check | none |
| Finalists may have judges run the plug test | `lucubra plug-test` works from a clean clone | T-036 |

Deadline: **Wed 23 Dec 2026, 11:59 PM IST**.

## Judging (100 points)

| Criterion | Points | Our evidence |
| --- | --- | --- |
| Use of Tirion and SonarQube | 25 | Headless agents with result-json, hooks, custom agents, skills; SonarQube gate, taint oracle, MCP reads and write-back |
| Use of Omega | 25 | Durable run, crew, society debate, bitemporal memory, ground-truth contract, budgets, approvals, webhook, tracing, dream run |
| Tools working together (tie-break) | 20 | Webhook to Omega to Tirion to SonarQube re-analysis to Omega promotion to SonarQube status |
| Would a real team leave it running | 20 | KEV/EPSS queue under budget, re-proof, approvals, plug test, Grype consumes the feed |
| Demo | 10 | Grype count drop, plug pull, statement flip |

## Prizes

| Prize | Award |
| --- | --- |
| Best use of Tirion and Omega together | $1,500 |
| Best use of Tirion | $1,000 |
| Best use of Omega | $1,000 |
| Best Morning Report | AirPods 5 for each team member |
| Best social post | Keychron keyboard (posts on X and LinkedIn tagging Sonar, Future AGI, WeMakeDevs, before close) |
| Draw for starring the Omega repo | Apple HomeView |

## Links

- Resources: https://www.wemakedevs.org/hackathons/nightshift/resources
- Tirion sign-up: https://fandf.co/4fYVui1 ; quickstart: https://www.tirioncode.com/docs/quickstart/
- Omega quickstart: `docs/public-docs/get-started/quickstart.md` in [future-agi/omega](https://github.com/future-agi/omega); cookbook `examples/cookbook/README.md`
- SonarQube Cloud sign-up: https://www.sonarsource.com/products/sonarqube/cloud/signup-free/
- Discord: https://discord.gg/wemakedevs

## Things a person must do (agents cannot)

- Register every team member.
- Submit the feedback form.
- Post on X and LinkedIn from your own accounts.
- Star the Omega repo from the registered GitHub account.
- Approve making the repo public.
