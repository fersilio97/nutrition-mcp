#!/usr/bin/env bash
# Print the cross-repo autonomy digest as Markdown.
# Usage: digest.sh "<repo> <repo> …"   (names under the same owner)
# Needs GH_TOKEN with read access to every listed repo (the owner's PAT).
# Also writes counts to $GITHUB_OUTPUT when set: needs_you=<n> merged=<n>.
set -uo pipefail

owner="${GITHUB_REPOSITORY%%/*}"
repos="$1"
since=$(date -u -d "1 day ago" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-1d +%Y-%m-%dT%H:%M:%SZ)
line='.[] | "- [#\(.number)](\(.url)) \(.title)"'

total_needs=0
total_merged=0
body=""
for repo in $repos; do
  R="$owner/$repo"
  if ! gh repo view "$R" --json name >/dev/null 2>&1; then
    body+=$'\n'"## $repo"$'\n'"_Not readable with this token._"$'\n'
    continue
  fi
  needs_i=$(gh issue list --repo "$R" --state open --label "👤 needs-you" --limit 50 --json number,title,url -q "$line" 2>/dev/null)
  needs_p=$(gh pr list --repo "$R" --state open --label "👤 needs-you" --limit 50 --json number,title,url -q "$line" 2>/dev/null)
  blocked=$(gh issue list --repo "$R" --state open --label blocked --limit 50 --json number,title,url -q "$line" 2>/dev/null)
  working=$(gh issue list --repo "$R" --state open --search "label:ready,in-progress" --limit 50 --json number,title,url -q "$line" 2>/dev/null)
  merged=$(gh pr list --repo "$R" --state merged --search "merged:>=${since%%T*}" --limit 50 --json number,title,url,mergedAt \
    -q ".[] | select(.mergedAt >= \"$since\") | \"- [#\(.number)](\(.url)) \(.title)\"" 2>/dev/null)

  n_needs=$(printf '%s\n%s\n' "$needs_i" "$needs_p" | grep -c '^- ' || true)
  n_merged=$(printf '%s\n' "$merged" | grep -c '^- ' || true)
  total_needs=$((total_needs + n_needs))
  total_merged=$((total_merged + n_merged))

  body+=$'\n'"## $repo"$'\n'
  [ "$n_needs" -gt 0 ] && body+=$'\n'"**👤 Needs you ($n_needs)**"$'\n'"$needs_i"$'\n'"$needs_p"$'\n'
  [ -n "$blocked" ] && body+=$'\n'"**Blocked**"$'\n'"$blocked"$'\n'
  [ -n "$working" ] && body+=$'\n'"**In progress**"$'\n'"$working"$'\n'
  [ -n "$merged" ] && body+=$'\n'"**Merged in the last 24 h**"$'\n'"$merged"$'\n'
  [ "$n_needs" -eq 0 ] && [ -z "$blocked" ] && [ -z "$working" ] && [ -z "$merged" ] && body+="_Nothing new._"$'\n'
done

echo "# 📋 Autonomy digest — $(date -u +'%a %d %b %Y, %H:%M UTC')"
echo
echo "**$total_needs** item(s) need you · **$total_merged** PR(s) merged in the last 24 h."
echo
echo "To act: open an item labelled 👤 needs-you, answer or decide, then swap the label for \`ready\` (issue) or merge (PR). Pause everything with the repo variable \`AUTONOMY_PAUSED=true\`."
echo "$body"
echo
echo "_Regenerated daily by .github/workflows/digest.yml. Do not edit: changes are overwritten._"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "needs_you=$total_needs" >> "$GITHUB_OUTPUT"
  echo "merged=$total_merged" >> "$GITHUB_OUTPUT"
fi
