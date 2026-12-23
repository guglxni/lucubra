# HACKATHON

Facts from the [Night Shift page](https://www.wemakedevs.org/hackathons/nightshift) and resources page, read 18 Dec 2026. If the page changes, the page wins.

## The brief

Build a small team of AI agents that handles a repetitive developer chore overnight. Build it with Tirion, run it on Omega, keep the code clean with SonarQube Cloud.

## Rules, read again on 23 Dec 2026

From the [rules page](https://www.wemakedevs.org/hackathons/nightshift/rules). State is what is true today, not what is planned.

| Rule | State in this repo |
| --- | --- |
| Solo or a team of up to 4, one team each | A person confirms this |
| Code, agents and SonarQube project created 17 to 23 December | First commit 18 Dec 2026; SonarQube project created 22 Dec 2026 |
| Built with Tirion, agents run on Omega | Every step of the night is an Omega durable step. Tirion built part of the code; the README says which part, and which part Claude Code built |
| Public repo, open-source license, README, no secrets | Public, Apache-2.0; the signing key lives outside the repo |
| `main` passes the event's SonarQube quality gate; the gate may not be changed or weakened | See the badge in the README. Findings are fixed in code, never suppressed |
| 6 hours or more unattended, with a log | [nights/2026-12-22-unattended/runs/2026-12-22.jsonl](../nights/2026-12-22-unattended/runs/2026-12-22.jsonl): 6 h 0 min 1 s, 0 failed cycles |
| Video of 3 minutes or less with Tirion, the agents running and the pull-the-plug test; feedback form | Made; [DEMO.md](DEMO.md) says where each shot comes from. A person reviews, uploads and submits it |
| No employer code, data or secrets | A person confirms this |
| No faked logs, staged demos or recycled projects | Failed nights are kept and reported as failed |

Deadline: **Wed 23 Dec 2026, 11:59 PM IST**.

## Judging (100 points)

| Criterion | Points | What the judges ask for |
| --- | --- | --- |
| Tirion and SonarQube | 25 | Tirion central to the build, SonarQube issues found and fixed where you can see it, the gate passing on real code |
| Omega | 25 | Clear roles that hand work to each other, progress saved, no finished work repeated after a restart, a long unattended run with a readable log |
| Tools working together (tie-break) | 20 | Best level: Omega agents hand every code change to Tirion, and nothing merges until SonarQube passes it |
| Would a real team leave it running | 20 | A real chore, and work that can be trusted |
| Demo | 10 | Clear, 3 minutes or less, both tools, the pull-the-plug test |

For the top finalists the judges run the pull-the-plug test themselves: `node bin/lucubra.ts plug-test`.

## Bonus prizes

| Prize | What is judged | Our entry |
| --- | --- | --- |
| Best Morning Report | Clear, useful, honest about what went wrong, fun to read; shown in the demo | `report/<date>.html`, `.md`, a short `.txt`, and the same report on Telegram with a voice note |
| Best social media post | One post on X and one on LinkedIn, both saying it is for the Night Shift hackathon and tagging all three; links go in the submission, posts up before the deadline | A person posts. X: @SonarSource, @FutureAGI_, @WeMakeDevs. LinkedIn: Sonar, Future AGI, WeMakeDevs |
| HomeView draw | Omega starred on GitHub before the deadline | A person stars it |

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
- Review and upload the demo video.
