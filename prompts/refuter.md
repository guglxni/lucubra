# Task: refute the claim for {{advisoryId}} in {{repo}}@{{baseSha7}}

Agent: refuter (read only).

Use only the read and search tools, no shell.

Claim: {{status}} / {{justification}}: {{impactStatement}}
Evidence offered: {{evidenceIds}}

Try to find: a caller of {{symbol}} the evidence missed (dynamic access, re-exports, a second copy of {{package}} in package-lock.json, scripts, jobs), or an attacker-controlled flow into {{argument}}.

Answer JSON only:
{"refuted": true|false, "counterexample": "<file:line and how>" | null, "checked": ["<what you looked at>"]}
