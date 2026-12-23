# DEMO (3 minutes or less)

The video is 2 minutes 58 seconds, 1080p, with captions. Claude Code wrote the script, modelled and animated the miniature world in Blender, and edited it; the voices are AI voices from ElevenLabs. The dolls, lamp and paper are illustration. The evidence is not: every terminal is a recording of a real run on 23 December, and where it is sped up, the screen says so.

The rules ask the video to show three things: building with Tirion, the agents running, and the pull-the-plug test.

| Time | On screen | Where it comes from |
| --- | --- | --- |
| 0:00 | 1 AM, seven alerts land on the desk | The seven alerts of the seeded target app, with their real ids |
| 0:11 | Title and the crew | |
| 0:19 | The two studies: 8,794,658 statements with no reason, and one model of nine above 70% | [RESEARCH.md](RESEARCH.md) |
| 0:40 | How one alert is cleared: the thread that never reaches `_.template`, 425 requests as 425 beads, Tirion tries to refute it | The published nights; the Tirion quote is from [the first try](../nights/2026-12-22-first-try/) |
| 1:05 | **Building with Tirion** | Recorded session: Tirion fixes the timeline in our own report and writes the test |
| 1:17 | **The agents running** | A full night with fixes on, recorded from start to finish, then the figures of [the unattended night](../nights/2026-12-22-unattended/) |
| 1:31 | **Pull the plug** | `kill -9` on a running night while Tirion is mid-check, then the same command again. Both windows are cut from one recording. The lamp goes out at the kill and comes back at the restart |
| 1:50 | The morning report on a phone, the failed first try, and the voice note | The bot's real words from both runs, redrawn at reading size; the voice is the bot's own script and voice |
| 2:11 | Tirion's upgrade and test, and the SonarQube result | Pull request [#3](https://github.com/guglxni/lucubra/pull/3) |
| 2:28 | The log's tree with its real hashes, `verify`, and Grype with and without the VEX view | [Unattended night](../nights/2026-12-22-unattended/) |
| 2:41 | SonarQube on `main` | The project page |
| 2:49 | Repo link and credits | |

What the video does not claim: the two recorded nights were started by hand and are short. Only the published six-hour run is called unattended.

Run the kill yourself: `node bin/lucubra.ts plug-test`.

Keep pull requests 2 and 3 unmerged until the video is submitted: merging them removes the vulnerable semver the demo is about.
