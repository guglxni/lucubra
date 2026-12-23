# Published nights

Four real runs from 22 and 23 December 2026, on a Mac mini. The run logs, signed evidence and VEX feeds are copied unedited. The reports were rebuilt afterwards from the same files with `lucubra report`, because the report page was improved during those two days.

| Folder | What it was | Length (IST) | Cycles | Result |
| --- | --- | --- | --- | --- |
| [2026-12-22-unattended](2026-12-22-unattended/report/2026-12-22.md) | **The unattended run.** A clean clone that nobody touched and that pulled no new code. [Run log](2026-12-22-unattended/runs/2026-12-22.jsonl) | 2:53 to 8:54 AM, 6 h 0 min 1 s | 18 recorded, 0 failed | 5 not affected, 2 affected, both upgrades passed the ladder |
| [2026-12-22-first-try](2026-12-22-first-try/report/2026-12-22.md) | The first attempt. It failed, then recovered with help. [Run log](2026-12-22-first-try/runs/2026-12-22.jsonl) | 1:00 to 7:00 AM, 6 h 0 min 3 s | 15 recorded, 4 failed | Same answers once it worked |
| [2026-12-23-pull-requests](2026-12-23-pull-requests/report/2026-12-23.md) | A short night with `--fix pr`. Tirion wrote pull requests [#2](https://github.com/guglxni/lucubra/pull/2) and [#3](https://github.com/guglxni/lucubra/pull/3). [Run log](2026-12-23-pull-requests/runs/2026-12-23.jsonl) | 5:54 to 6:12 AM | 1 recorded, 0 failed | SonarQube passed both; neither was merged by Lucubra |
| [2026-12-23-code-change](2026-12-23-code-change/report/2026-12-23.md) | A short evening run with the full crew. The demo app's code was changed on purpose while it ran. [Run log](2026-12-23-code-change/runs/2026-12-23.jsonl) | @@LEN@@ | @@CYC@@ | 3 answers withdrawn and flipped to affected. Tirion wrote [#5](https://github.com/guglxni/lucubra/pull/5) and [#6](https://github.com/guglxni/lucubra/pull/6), SonarQube passed both, and one upgrade was refused |

## What to know when reading them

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
```
