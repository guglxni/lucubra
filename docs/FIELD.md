# FIELD

What other Night Shift teams are building, so Lucubra stays different. Method: GitHub repository search for Night Shift related names and topics created since 10 Dec 2026, read on 18 Dec 2026. Counts are approximate and will grow during the week.

| Category | Approx. repos | Examples |
| --- | --- | --- |
| Total found | about 140 | |
| SonarQube issue fix crews | about 50 | `TPGoFighting/night-crew`, `Anirudh-0617/nightshift-crew`, `Sridhar1030/nightShift` |
| Flaky test or regression crews | about 30 | |
| PR or merge review crews | about 15 | |
| Dependency upgrade crews | about 11 | `zohuyhieuzo03/nightshift-dependency-watch` |
| Mutation testing crews | about 6 | |
| Hash-chained or ledger logs | several | `dunoil/night-clerk`, `Avishkar74/heyBoss`, `Dancan254/nightshift-ledger` |

None of the repos found mention VEX, exploitability or reachability. That is the gap Lucubra fills.

What overlaps and how we differ:

- **Fix crews.** Lucubra fixes too, but most nights end in an evidence-carrying statement, because most advisories are not reachable and automated fix rates are low (about 15 to 20% in published studies).
- **Dependency crews.** They upgrade. Lucubra first asks whether the upgrade is needed, and when it is, proves the fix with the probe as a regression test.
- **Ledgers.** A hash chain shows order. An RFC 9162 tree adds inclusion and consistency proofs that a third party can check without reading the whole log, and DSSE signatures bind each entry to a key.

Re-run the search before the demo:

```bash
gh api -X GET search/repositories -f q='nightshift created:>=2026-12-10' -f per_page=100 --jq '.total_count'
gh api -X GET search/repositories -f q='vex nightshift' --jq '.total_count'
```
