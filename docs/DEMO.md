# DEMO (3 minutes or less)

Record at 1080p. Show real terminals and real run files, not slides, except the title card. Nothing on screen may be staged: every run shown is one whose log is in this repo. Each beat lists what is on screen and the line to say.

The rules ask the video to show three things: building with Tirion, the agents running, and the pull-the-plug test. The morning report is judged for its own bonus, so it gets its own beat.

| Time | On screen | Say |
| --- | --- | --- |
| 0:00 to 0:12 | Title card: "Not affected, says who?" and the repo URL | "Security teams wake up to alerts that mostly don't apply. Lucubra works the night shift, proves which ones matter, and signs the proof." |
| 0:12 to 0:40 | `nights/2026-12-22-unattended/report/2026-12-22.html`, scrolled slowly: Headline, Needs you, What went wrong | "This is what you read with your coffee. Seven alerts: five were noise, two are real. And here is what went wrong, because the report has to admit it." |
| 0:40 to 1:05 | A real Tirion session building a module (sped up, and say so) | "We built it with Tirion, and Tirion is on the crew too. It tries to break every all-clear, and it writes the fixes." |
| 1:05 to 1:35 | `nights/2026-12-22-unattended/runs/2026-12-22.jsonl`, first and last lines, then pull request 3: the version change and the new test | "Tirion moves the package to the fixed version and writes a test. Lucubra runs that test on the old version as well. If it passes there, it proves nothing, and goes back." |
| 1:35 to 2:20 | `node bin/lucubra.ts plug-test`: SIGKILL mid-step, restart, finish | "Now pull the plug, for real. Omega picks up at the last finished step. No step is redone, no log entry is written twice." |
| 2:20 to 2:40 | `node bin/lucubra.ts verify --dir nights/2026-12-22-unattended --key keys/lucubra.pub`, then `grype dir:target-app` with and without the VEX view | "Every answer is signed into a log anyone can check offline. Feed it to a scanner and the noise drops." |
| 2:40 to 2:55 | SonarQube project page, gate green on `main` | "SonarQube judges the code. When it went red on us, we fixed the code, not the gate." |
| 2:55 to 3:00 | Repo link | "Tirion builds, Omega runs the night, SonarQube keeps it honest. Lucubra." |

If there is room in the report beat, cut to `nights/2026-12-22-first-try/report/2026-12-22.html`, with its four failed cycles: "The first try failed four times, because git wanted a person's passphrase at 1 AM. The report says so." Do not call that run unattended. See [nights/README.md](../nights/README.md) for what each run shows.

A story worth a sentence if there is room: in a rehearsal, Tirion as refuter found an attack path through a template that a lodash all-clear had missed. Following that up showed our own probe had been blind to every lodash call. We fixed the probe, and it must now prove it can see before its answer counts.

Worth showing in the 1:05 beat: pull requests [#2](https://github.com/guglxni/lucubra/pull/2) and [#3](https://github.com/guglxni/lucubra/pull/3), written by Tirion in a short night on 23 Dec, each with its SonarQube result. They come from that short night, not from the long run, so say so. Keep both unmerged until the video is recorded: merging them removes the vulnerable semver the demo is about.

Prep checklist: `npm ci --ignore-scripts` and `npm run setup:target` done; key loaded, and never on screen; Grype database updated; notifications off; font 18 pt or larger; one take per beat, cut together; total length under 3:00.
