---
name: tirion-headless
description: How to call Tirion from Lucubra code as a bounded, resumable, non-interactive job. Use whenever code spawns tirion.
---

# Calling Tirion headless

Always this shape (flags from the Tirion automation docs, checked 18 Dec 2026):

```bash
tirion -p @<task-file.md> --cd <worktree> --format result-json \
  --prompt-permission-mode fail-on-ask --timeout <seconds>
```

Add `--mode ask` for read-only review (Critic). Add `--allow-network` only for the Prober when it must fetch an advisory's fix commit test, never for the Fixer.

For the Fixer add `--access workspace` (edits inside the worktree only) and deny `shell`, `webfetch`, `websearch`, `vortex_*`, `browser_*` and `mcp__*`. Tool names come from `tirion permissions tools`; without `--access workspace` a fresh worktree stops at the first edit (checked on 0.6.0, 23 Dec 2026).

## Steps in code (`src/fixer/tirion.ts`)

1. Build the task file from a template in `prompts/` (finding, symbol, acceptance, do-not-touch list). Keep it short.
2. Look up a saved `session_id` for the idempotency key. If present, call with `--resume <session_id>` instead of a new prompt.
3. Run through Omega's `SubagentSupervisor` with a `createShellSubagentProfile({ id, name, command: "tirion", args, env, timeoutMs })` and a `LocalSandbox({ mode: "local", root: worktree, inheritEnv: false })` so secrets do not leak into Tirion's environment.
4. Parse stdout as JSON: `final_text`, `outcome`, `session_id`, `usage`. Save `session_id` immediately.
5. Add `usage` cost to the spend ledger.
6. Exit codes: 0 ok; 1 failed or approval requested (mark `deferred`); 2 malformed (bug in our call, fail the step); 3 name not found; 75 provider connection lost (rerun with `--resume`, safe); 130 or 143 signal or timeout (one retry, then `deferred`).

## Never

- Call without `--format result-json`, `--prompt-permission-mode fail-on-ask` and `--timeout`.
- Pass tokens or the signing key path in `env`.
- Trust `final_text` as evidence. Run the artifact it produced.
