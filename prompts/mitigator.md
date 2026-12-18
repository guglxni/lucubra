# Task: guard {{advisoryId}} in {{repo}}@{{baseSha7}} (no fixed version exists)

Agent: fixer, kind code-guard. Worktree: {{worktree}}.

Reachable path (from Tracer and Prober): {{pathSummary}}
Attacker-controlled input: {{sourceSummary}}

Add the smallest guard that stops attacker input reaching {{symbol}}({{argument}}) and one test that the probe confirms. Then write a one-sentence action statement a customer can follow until upstream ships a fix.

Acceptance: probe probes/{{advisoryId}} prints NOT_REACHED for attacker input; full suite passes; diff under {{maxChangedLines}} lines.
This change is queued for human approval before merge.
