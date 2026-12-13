#!/usr/bin/env bash
# Print a Markdown summary of the autonomous loop's last N days (default 7)
# for the weekly retro. Read-only. Needs GH_TOKEN and GITHUB_REPOSITORY.
# A section that hits the row limit says so; a failed query prints an error line
# under its section, the other sections still run, and the exit code is 1.
set -euo pipefail

R="$GITHUB_REPOSITORY"
days="${1:-7}"
since=$(date -u -d "$days days ago" +%F 2>/dev/null || date -u -v-"$days"d +%F)
owner="${R%%/*}"
limit=50
failed=0

# section TITLE COMMAND...: print the heading, run the command, then note if the
# output reached the limit (rows may be missing) or the command failed.
section() {
  local title="$1" out err rc=0 n
  shift
  echo; echo "## $title"
  err=$(mktemp)
  out=$("$@" 2>"$err") || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "**ERROR: query failed (exit $rc): $(tr '\n' ' ' <"$err" | cut -c1-300)**"
    failed=1
  else
    [ -z "$out" ] || echo "$out"
    n=$(grep -c '^- ' <<<"$out" || true)
    [ "$n" -lt "$limit" ] || echo "**Note: truncated at $limit; this section may be missing rows.**"
  fi
  rm -f "$err"
}

issue_line='.[] | "- #\(.number) [\(.state)] \(.title) — labels: \([.labels[].name]|join(", "))"'
json=number,title,state,labels

echo "# Autonomous loop activity since $since ($R)"

section "Autonomous PRs merged" \
  gh pr list --repo "$R" --state merged --label autonomous --search "merged:>=$since" --limit "$limit" \
  --json "$json" -q "$issue_line"

section "Autonomous PRs still open (left for review or stuck)" \
  gh pr list --repo "$R" --state open --label autonomous --limit "$limit" \
  --json "$json" -q "$issue_line"

section "Issues failed (Claude could not finish)" \
  gh issue list --repo "$R" --state all --label failed --search "updated:>=$since" --limit "$limit" \
  --json "$json" -q "$issue_line"

section "Issues waiting on the owner (👤 needs-you)" \
  gh issue list --repo "$R" --state open --label "👤 needs-you" --limit "$limit" \
  --json "$json" -q "$issue_line"

section "Issues closed as not planned (rejected or duplicate)" \
  gh issue list --repo "$R" --state closed --search "reason:\"not planned\" closed:>=$since" --limit "$limit" \
  --json "$json" -q "$issue_line"

section "Scout and strategist issues filed" \
  gh issue list --repo "$R" --state all --search "created:>=$since label:source:scout,source:strategist" --limit "$limit" \
  --json "$json" -q "$issue_line"

# Out of scope for the limit/failure handling above: left as it was.
echo; echo "## Owner comments on issues and PRs (feedback to the loop)"
gh api -X GET "repos/$R/issues/comments" -f since="${since}T00:00:00Z" -f per_page=100 --paginate \
  -q ".[] | select(.user.login == \"$owner\") | select(.body | startswith(\"Triage:\") | not)
       | \"- \(.html_url | split(\"/\") | .[-1] | split(\"#\") | .[0]) \(.body | gsub(\"\\n\"; \" \") | .[0:300])\""

exit "$failed"
