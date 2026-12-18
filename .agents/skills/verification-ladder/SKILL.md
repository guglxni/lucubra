---
name: verification-ladder
description: Running or changing a rung of the eight-rung verification ladder before any merge. Use for src/verify/.
---

# Verification ladder

Rungs in order (DESIGN section 5, math in docs/math/06-verification-ladder.md): diff policy, hidden repro, full suite, changed-line coverage 100%, Stryker on changed ranges with `thresholds.break` and the guard mutant killed, one kill-survivors round, critic veto, SonarQube gate then merge.

Each rung is a function `(ctx) => Promise<RungResult>` that hashes its artifact. First failure stops the ladder and the receipt is `refused`.

Commands:

```bash
npm ci --ignore-scripts
npx vitest run --coverage                     # lcov at coverage/lcov.info
npx stryker run --mutate "src/routes/render.ts:12-30"
gh api -X PUT repos/<owner>/lucubra-target/pulls/<n>/merge -f merge_method=squash
```

Never: lower thresholds, skip a rung, or let the Fixer see the hidden repro test. Dependency upgrades replace rung 2 with "OSV advisory gone, no new advisory".
