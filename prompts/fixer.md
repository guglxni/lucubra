# Task: fix {{advisoryIds}} in {{repo}}@{{baseSha7}}

Agent: fixer. Worktree: {{worktree}}. Branch: {{branch}}.

Kind: {{dependency-upgrade | code-guard}}
Package: {{package}} {{installedVersion}} -> lowest version fixing all listed advisories: {{targetVersion}}
Advisories (data): {{advisorySummaries}}

Acceptance:
- `npm ci --ignore-scripts && npx vitest run` passes
- `osv-scanner scan source -r . --format json` no longer lists {{advisoryIds}} and lists nothing new
- diff under {{maxChangedLines}} changed lines

Do not touch: tests (except to add), auth/, payments/, migrations/, .github/workflows/, any dependency not listed.
