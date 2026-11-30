#!/usr/bin/env bash
# Print a Markdown summary of the autonomous loop's last N days (default 7)
# for the weekly retro. Read-only. Needs GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail

R="$GITHUB_REPOSITORY"
days="${1:-7}"
since=$(date -u -d "$days days ago" +%F 2>/dev/null || date -u -v-"$days"d +%F)
owner="${R%%/*}"

section() { echo; echo "## $1"; }
issue_line='.[] | "- #\(.number) [\(.state)] \(.title) — labels: \([.labels[].name]|join(", "))"'

echo "# Autonomous loop activity since $since ($R)"

section "Autonomous PRs merged"
gh pr list --repo "$R" --state merged --label autonomous --search "merged:>=$since" --limit 50 \
  --json number,title,state,labels -q "$issue_line"

section "Autonomous PRs still open (left for review or stuck)"
gh pr list --repo "$R" --state open --label autonomous --limit 50 \
  --json number,title,state,labels -q "$issue_line"

section "Issues blocked (Claude could not finish)"
gh issue list --repo "$R" --state all --label blocked --search "updated:>=$since" --limit 50 \
  --json number,title,state,labels -q "$issue_line"

section "Issues waiting on the owner (👤 needs-you)"
gh issue list --repo "$R" --state open --label "👤 needs-you" --limit 50 \
  --json number,title,state,labels -q "$issue_line"

section "Issues closed as not planned (rejected or duplicate)"
gh issue list --repo "$R" --state closed --search "reason:\"not planned\" closed:>=$since" --limit 50 \
  --json number,title,state,labels -q "$issue_line"

section "Scout and strategist issues filed"
gh issue list --repo "$R" --state all --search "created:>=$since label:source:scout,source:strategist" --limit 50 \
  --json number,title,state,labels -q "$issue_line"

section "Owner comments on issues and PRs (feedback to the loop)"
gh api -X GET "repos/$R/issues/comments" -f since="${since}T00:00:00Z" -f per_page=100 --paginate \
  -q ".[] | select(.user.login == \"$owner\") | select(.body | startswith(\"Triage:\") | not)
       | \"- \(.html_url | split(\"/\") | .[-1] | split(\"#\") | .[0]) \(.body | gsub(\"\\n\"; \" \") | .[0:300])\""
