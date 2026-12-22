#!/bin/sh
# Overnight runner for the Mac mini. Keeps the Mac awake for the whole night
# with caffeinate and runs `lucubra night` for LC_HOURS hours (default 6.5).
# A restart the same night resumes from Omega's journal.
#
# Set LC_PUSH=1 to commit and push the night's evidence, VEX feed, run log and
# report to main when the night ends. Off by default.
set -eu
cd "$(dirname "$0")/.."
mkdir -p runs
STAMP=$(date -u -v-6H +%F 2>/dev/null || date -u -d '6 hours ago' +%F)
OUT="runs/$STAMP.out"
echo "lucubra night starting $(date -u +%FT%TZ)" >> "$OUT"
status=0
caffeinate -dimsu node --no-warnings bin/lucubra.ts night \
  --hours "${LC_HOURS:-6.5}" --interval-min "${LC_INTERVAL_MIN:-30}" --pull "$@" >> "$OUT" 2>&1 || status=$?
echo "lucubra night ended with status $status at $(date -u +%FT%TZ)" >> "$OUT"
if [ "${LC_PUSH:-0}" = "1" ]; then
  git add evidence vex runs report
  git commit -m "Night $STAMP: evidence, VEX feed, run log and report" >> "$OUT" 2>&1 || true
  git push origin HEAD:main >> "$OUT" 2>&1 || echo "push failed; commit is local" >> "$OUT"
fi
exit "$status"
