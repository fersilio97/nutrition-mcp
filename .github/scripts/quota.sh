#!/usr/bin/env bash
# Quota guard for proactive runs (scout, strategist, retro, global-strategist).
# Prints `go=true` or `go=false` on stdout (a one-line reason goes to stderr).
# Always exits 0: the caller decides what to do with the answer.
#
# Inputs (environment, all optional):
#   CLAUDE_WEEK_PCT    weekly usage 0-100, published by deploy/push-usage.sh
#   CLAUDE_WEEK_RESET  epoch seconds when that weekly window resets
#   CLAUDE_WEEK_LIMIT  pause at or above this percentage (default 85)
#   NOW                epoch seconds, for tests (default: current time)
#
# A percentage whose window has already reset is stale and counts as 0, so a Mac
# that was off at the end of a week cannot keep the loop paused. Missing or
# non-numeric values fail open (go=true).
set -u

num() { case "${1-}" in ''|*[!0-9]*) return 1;; *) return 0;; esac; }

pct="${CLAUDE_WEEK_PCT-}"
reset="${CLAUDE_WEEK_RESET-}"
limit="${CLAUDE_WEEK_LIMIT-}"
now="${NOW:-$(date +%s)}"

num "$limit" || limit=85
num "$now" || now=$(date +%s)

if ! num "$pct"; then
  echo "quota: CLAUDE_WEEK_PCT missing or invalid, going" >&2
  echo "go=true"; exit 0
fi
if num "$reset" && [ "$reset" -gt 0 ] && [ "$now" -ge "$reset" ]; then
  echo "quota: window reset at $reset has passed, usage $pct% is stale (counted as 0), going" >&2
  echo "go=true"; exit 0
fi
if [ "$pct" -lt "$limit" ]; then
  echo "quota: $pct% < $limit%, going" >&2
  echo "go=true"
else
  echo "quota: $pct% >= $limit%, pausing proactive runs" >&2
  echo "go=false"
fi
exit 0
