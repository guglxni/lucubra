#!/usr/bin/env bash
# Tirion PreToolUse hook (see .tirion/hooks.json).
# Tirion passes the tool call as JSON on stdin. Exit 0 lets it run; exit 2 blocks it and stderr is the reason.
#
# The stdin field names are not documented yet (VERIFICATION-LOG open check 3), so this script:
#   1. logs every payload to .cache/hook-payloads.jsonl so PLAN T-015 can read the real shape, and
#   2. applies a text-level guard that does not depend on field names.
# Tighten it to exact fields once T-015 confirms them.
#
# Modes, set by Lucubra in the Tirion process environment:
#   LC_GUARD_MODE unset   -> interactive build session, log only
#   LC_GUARD_MODE=probe   -> writes allowed only under probes/
#   LC_GUARD_MODE=tests   -> writes allowed only under test/ and probes/ (kill-survivors rung)
#   LC_GUARD_MODE=fix     -> no writes to fail-closed paths or tests deletion
set -euo pipefail

payload="$(cat)"
mkdir -p .cache
printf '%s\n' "$payload" >> .cache/hook-payloads.jsonl

mode="${LC_GUARD_MODE:-}"
[[ -z "$mode" ]] && exit 0

block() { echo "lucubra guard ($mode): $1" >&2; exit 2; }

# Never allowed in any agent mode.
if grep -Eq 'git (push|commit|reset --hard|rebase)|gh (pr merge|api -X PUT)|rm -rf /|curl[^|]*\| *(sh|bash)' <<<"$payload"; then
  block "git history, merges and piped installs are done by the worker, not by agents"
fi
if grep -Eq '\.lucubra/|LUCUBRA_KEY|SONAR_TOKEN|SONARQUBE_TOKEN|GH_TOKEN|GITHUB_TOKEN' <<<"$payload"; then
  block "secrets are out of scope for agents"
fi

# Fail-closed paths in the target app.
if grep -Eq '(^|[^a-z])(auth|payments|migrations)/|\.github/workflows/' <<<"$payload" && grep -Eq '(>|tee |sed -i|mv |cp |rm |write|edit)' <<<"$payload"; then
  block "fail-closed path; this change must be queued for a person"
fi

case "$mode" in
  probe)
    if grep -Eq '(>|tee |sed -i|mv |cp |rm |write|edit)' <<<"$payload" && grep -Eq '(src/|package(-lock)?\.json|test/)' <<<"$payload"; then
      block "the Prober may only write under probes/"
    fi
    ;;
  tests)
    if grep -Eq '(>|tee |sed -i|mv |cp |rm |write|edit)' <<<"$payload" && grep -Eq '(src/|package(-lock)?\.json)' <<<"$payload"; then
      block "this round may only add tests"
    fi
    ;;
  fix)
    if grep -Eq '\.(skip|only)\(|xit\(|it\.todo' <<<"$payload"; then
      block "skipping or focusing tests is not allowed"
    fi
    if grep -Eq 'rm [^|;]*test' <<<"$payload"; then
      block "deleting tests is not allowed"
    fi
    ;;
esac
exit 0
