# DEMO (3 minutes or less)

Record at 1080p. Show real terminals, not slides, except the title card. Each beat lists what is on screen and the line to say.

| Time | On screen | Say |
| --- | --- | --- |
| 0:00 to 0:12 | Title card: "Not affected, says who?" and the repo URL | "Every morning security teams get dozens of advisories that don't apply. Lucubra proves which ones, overnight, and signs the proof." |
| 0:12 to 0:35 | `grype dir:target-app` with N findings, then the morning report page | "Last night our crew looked at every advisory in this app. Here's what it decided, with the reason and the evidence for each." |
| 0:35 to 1:05 | Tirion session building a module (sped up 4x), then the run log showing Prober, Tracer, Refuter steps | "We built it with Tirion, and Tirion is also on the crew: it writes a probe test that tries to reach the vulnerable function from every route. Jelly's call graph and SonarQube taint analysis check it independently, and a Refuter tries to break the claim." |
| 1:05 to 1:30 | One statement: justification, evidence ids; `lucubra verify` passing | "Omega only publishes a claim when two different kinds of evidence agree and the refuter fails. Every statement is signed into an append-only log anyone can check." |
| 1:30 to 1:50 | `grype dir:target-app`, then the same with `--vex vex/lucubra.openvex.grype-view.json --show-suppressed`, count drops | "Feed the answers to a scanner and the noise drops. These lodash advisories are gone because the app never calls the vulnerable functions." |
| 1:50 to 2:20 | Pull-the-plug: `lucubra plug-test`, `kill -9` mid-probe, restart, run finishes, no duplicate PR, consistency proof OK | "Pull the plug mid-run. Omega resumes from the last step. No duplicate branch, PR or log entry, and the log proves nothing was rewritten." |
| 2:20 to 2:50 | Flip: PR that adds `_.template` to a route merged; next night statement flips to affected, Fixer upgrades lodash to 4.18.x, ladder and gate green, withdrawal in the log; as-of query shows yesterday's answer | "Code changes, so the answer changes. The next night it re-proves, flips to affected, ships the fix through an eight-rung ladder and a green SonarQube gate, and records the withdrawal. Ask what we told customers yesterday and you still get yesterday's answer." |
| 2:50 to 3:00 | SonarQube project page, gate green; repo link | "Tirion builds it, Omega runs it, SonarQube keeps it honest. Lucubra." |

Prep checklist: seeded target app reset; key loaded; budget set; Grype database updated before recording; screen font 18 pt or larger; one take per beat, cut together.
