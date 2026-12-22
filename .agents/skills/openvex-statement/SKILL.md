---
name: openvex-statement
description: Writing, validating and superseding OpenVEX v0.2.0 statements with evidence. Use for src/vex/openvex.ts and supersede.ts.
---

# OpenVEX statements

Spec: openvex/spec `OPENVEX-SPEC.md`. Context `https://openvex.dev/ns/v0.2.0`.

Statuses: `not_affected`, `affected`, `fixed`, `under_investigation`.
Justifications (for `not_affected`): `component_not_present`, `vulnerable_code_not_present`, `vulnerable_code_not_in_execute_path`, `vulnerable_code_cannot_be_controlled_by_adversary`, `inline_mitigations_already_exist`.

Rules Lucubra adds (the four properties, DESIGN section 3):

1. `not_affected` always has `justification` and an `impact_statement` in plain words.
2. `status_notes` lists evidence ids that resolve to log leaves.
3. Statement `timestamp` is the promotion time; the document `timestamp` is publish time.
4. `affected` always has `action_statement` and `action_statement_timestamp`.
5. Superseding writes a new statement and a withdrawal leaf; the old one is never edited.

Products: `pkg:github/guglxni/lucubra-target@<sha>` with `subcomponents` of the npm purl (`pkg:npm/lodash@4.17.20`). Open check: which product id Grype matches for a `dir:` scan (VERIFICATION-LOG item 9).

Check every night that vexctl loads it unchanged: `vexctl merge --id check vex/lucubra.openvex.json` (vexctl v0.4.4 has no `validate` command; `src/vex/tools.ts` compares the statements). Consume: `grype dir:target-app --vex vex/lucubra.openvex.json --show-suppressed`.

VEX-Bench categories map to OpenVEX per DESIGN section 7 (our mapping).
