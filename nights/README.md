# Published nights

Six real runs from 22 to 24 December 2026, on a Mac mini. The run logs, signed evidence and VEX feeds are copied unedited. The reports were rebuilt afterwards from the same files with `lucubra report`, because the report page was improved during those two days.

| Folder | What it was | Length (IST) | Cycles | Result |
| --- | --- | --- | --- | --- |
| [2026-12-22-unattended](2026-12-22-unattended/report/2026-12-22.md) | **The unattended run.** A clean clone that nobody touched and that pulled no new code. [Run log](2026-12-22-unattended/runs/2026-12-22.jsonl) | 2:53 to 8:54 AM, 6 h 0 min 1 s | 18 recorded, 0 failed | 5 not affected, 2 affected, both upgrades passed the ladder |
| [2026-12-22-first-try](2026-12-22-first-try/report/2026-12-22.md) | The first attempt. It failed, then recovered with help. [Run log](2026-12-22-first-try/runs/2026-12-22.jsonl) | 1:00 to 7:00 AM, 6 h 0 min 3 s | 15 recorded, 4 failed | Same answers once it worked |
| [2026-12-23-pull-requests](2026-12-23-pull-requests/report/2026-12-23.md) | A short night with `--fix pr`. Tirion wrote pull requests [#2](https://github.com/guglxni/lucubra/pull/2) and [#3](https://github.com/guglxni/lucubra/pull/3). [Run log](2026-12-23-pull-requests/runs/2026-12-23.jsonl) | 5:54 to 6:12 AM | 1 recorded, 0 failed | SonarQube passed both; neither was merged by Lucubra |
| [2026-12-23-code-change](2026-12-23-code-change/report/2026-12-23.md) | A short evening run with the full crew. The demo app's code was changed on purpose while it ran. [Run log](2026-12-23-code-change/runs/2026-12-23.jsonl) | 9:27 to 10:47 PM | 10 recorded, 0 failed | 3 answers withdrawn and flipped to affected. Tirion wrote [#5](https://github.com/guglxni/lucubra/pull/5) and [#6](https://github.com/guglxni/lucubra/pull/6), SonarQube passed both, and one upgrade was refused |
| [2026-12-23-debate](2026-12-23-debate/report/2026-12-23.md) | A short night with the new Omega parts: a debate, lessons and a merge inbox. The folder has the date the night began. [Run log](2026-12-23-debate/runs/2026-12-23.jsonl) | 24 Dec, 3:35 to 4:50 AM | 6 recorded, 0 failed | 1 not affected, 4 affected. Two upgrades passed SonarQube and wait in the inbox ([#10](https://github.com/guglxni/lucubra/pull/10), [#11](https://github.com/guglxni/lucubra/pull/11)), two were refused |
| [2026-12-23-json-server](2026-12-23-json-server/report/2026-12-23.md) | **A project I did not write:** [typicode/json-server](https://github.com/typicode/json-server) at release 0.17.4. [Run log](2026-12-23-json-server/runs/2026-12-23.jsonl) | 10:30 to 10:33 PM | 1 recorded, 0 failed | 101 alerts: 72 not affected, 0 affected, 29 undecided |

## What to know when reading them

- **json-server is someone else's project.** The answers are Lucubra's, not its maintainers', and nothing was sent to them or changed in their repository. 0.17.4 is an old stable release from September 2023; I chose it because it ships a `lodash` with two open advisories that Lucubra can check.
- **What it did there.** 70 of the 72 cleared alerts are in development tools that json-server does not ship. The other two are in `lodash`, which it does ship. For those, Lucubra started the real server, sent it 3,000 web requests and watched the risky functions. None was called, the call graph and the static refuter agreed, and Tirion tried to break both answers and could not. Grype then hides those two alerts when it reads the VEX feed.
- **What it could not do there.** 29 alerts stay undecided. Lucubra has a hand-written list of risky functions for three packages (`lodash`, `semver` and `minimist`), and says "still under investigation" for the rest instead of guessing. SonarQube and fixes were off.
- **It took a second try.** The first run marked both `lodash` alerts as affected, and that was wrong. The refuter had mistaken `argv._[0]`, a command line argument, for `lodash`, because both are called `_`. The same run showed that several versions of one package shared one piece of evidence. Both bugs are fixed and have tests, and this run started from an empty log afterwards.

- **What the debate run shows.** The call graph, the probe and the static refuter would have cleared two `lodash` alerts. A Defender and a Challenger, both Tirion, each said the claim was broken, so Lucubra marked both affected. I ran the inputs they named against the demo app afterwards, and each reached the function it was meant to reach. [The debates](2026-12-23-debate/evidence/debates) are published in full. Both agents agreed in the first round, so this run does not show a disagreement being settled.
- **Who wrote its fixes, and when.** Tirion wrote all four, but earlier that night, in another run on the same Mac and the same commit. This run found those branches, checked them again and opened the two pull requests. Its cost of $0.36 is the debates only, not the fixes.
- **What it does not show.** Nobody approved a merge while it ran, so it has no merge through the inbox and no "fixed" answer. The first cycle did the work and the other five replayed it. It ran from the code in [pull request #9](https://github.com/guglxni/lucubra/pull/9) before that was merged.

- **The code change run does not replace the six-hour one.** It is shorter, it ran in the evening, and I changed the demo app on purpose while it ran: [pull request #4](https://github.com/guglxni/lucubra/pull/4) added a route that calls lodash's `template`, and it was merged between the first and second cycles. The crew was not told; it found the change by pulling `main`. It shows what the long run could not: a later cycle finding something new, with Tirion writing the fixes and SonarQube connected all the way through.
- **What happened in it.** The first cycle found five alerts and cleared all five. The second pulled the new code, signed a withdrawal for three of those answers and marked them affected. For [GHSA-xxjr-mmjv-4gpg](../target-app/GROUND_TRUTH.md#the-label-route-23-december-evening) the call graph, the probe and the static refuter all said "not reachable". Tirion alone disagreed, and it was right, though the example input it gave does not work as written.
- **What went wrong in it.** One upgrade was refused because Tirion's own new test failed on the fixed version. Tirion's test for #6 also passes on the old version, so it does not prove that fix. One Tirion answer came back in the wrong shape and counted as "unknown".

- **The unattended run did its real work once.** Its first cycle took about four and a half minutes. Nothing changed after that, so 12 later cycles only rescanned for new advisories and 5 only replayed finished steps. None of them added log entries or Tirion cost. Some cycle numbers appear twice because the durable night replays a finished cycle after it wakes up.
- **The first try is not counted as unattended.** Its first four cycles failed at the fix step: git wanted the passphrase for a person's SSH signing key. It worked from the fifth cycle on, after that person unlocked the key. It also pulled new code from `main` during the night, so it assessed the app again each time the code changed. Its evidence log begins with entries from a setup test the afternoon before.
- **The fix for that failure** is in commit `58e12a3`: Lucubra's own commits no longer use anyone's signing key. The unattended run started from that commit.
- **The two long runs used an older fixer.** Plain npm made their upgrades, which the reports show as "writer unknown". Their upgrade branches stayed on the Mac and SonarQube never saw them. Only the two runs with `--fix pr` used the Tirion fixer.

## Check them yourself

```bash
node bin/lucubra.ts verify --dir nights/2026-12-22-unattended --key keys/lucubra.pub
node bin/lucubra.ts verify --dir nights/2026-12-22-first-try --key keys/lucubra.pub
node bin/lucubra.ts verify --dir nights/2026-12-23-pull-requests --key keys/lucubra.pub
node bin/lucubra.ts verify --dir nights/2026-12-23-code-change --key keys/lucubra.pub
node bin/lucubra.ts verify --dir nights/2026-12-23-debate --key keys/lucubra.pub
node bin/lucubra.ts verify --dir nights/2026-12-23-json-server --key keys/lucubra.pub
```

## Run it on another project

The project must be a Node HTTP server with a `package-lock.json`, written in CommonJS (`require`). A server that loads the package with `import` gets "undecided", not a false "safe".

```bash
git clone --depth 1 --branch v0.17.4 https://github.com/typicode/json-server nights/2026-12-23-json-server/app
npm ci --ignore-scripts --omit=dev --prefix nights/2026-12-23-json-server/app
node bin/lucubra.ts night --root nights/2026-12-23-json-server --date <a new date> --hours 0 --fix off --telegram off
```

For your own, copy [its config](2026-12-23-json-server/lucubra.config.json) and change the repository, the start command and the paths to test. The probe runs that project's code on your machine, without your tokens in its environment but not in a sandbox, so use it on projects you trust. `"outside": true` makes Lucubra refuse to write branches or pull requests there.
