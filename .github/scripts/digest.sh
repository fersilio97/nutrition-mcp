#!/usr/bin/env bash
# Print the cross-repo autonomy digest as Markdown.
# Usage: digest.sh "<repo> <repo> …"   (names under the same owner)
# Needs GH_TOKEN with read access to every listed repo (the owner's PAT).
# Also writes counts to $GITHUB_OUTPUT when set: needs_you=<n> merged=<n> errors=<repos with a failed query>.
set -uo pipefail

owner="${GITHUB_REPOSITORY%%/*}"
repos="$1"
since=$(date -u -d "1 day ago" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-1d +%Y-%m-%dT%H:%M:%SZ)
line='.[] | "- [#\(.number)](\(.url)) \(.title)"'

total_needs=0
total_merged=0
total_errors=0
body=""

# q <what> <gh args…>: run a gh list call. Output goes to stdout; on failure nothing
# is printed and <what> is appended to $errf (q runs in a subshell, so a file, not
# a variable), so a failed query is never mistaken for an empty one.
errf=$(mktemp); trap 'rm -f "$errf"' EXIT
q() {
  local what="$1" out; shift
  if out=$(gh "$@" 2>/dev/null); then printf '%s' "$out"; else echo "$what" >> "$errf"; fi
}
for repo in $repos; do
  R="$owner/$repo"
  if ! gh repo view "$R" --json name >/dev/null 2>&1; then
    body+=$'\n'"## $repo"$'\n'"_Not readable with this token._"$'\n'
    continue
  fi
  : > "$errf"
  needs_i=$(q "needs-you issues" issue list --repo "$R" --state open --label "👤 needs-you" --limit 50 --json number,title,url -q "$line")
  needs_p=$(q "needs-you PRs" pr list --repo "$R" --state open --label "👤 needs-you" --limit 50 --json number,title,url -q "$line")
  failed=$(q "failed issues" issue list --repo "$R" --state open --label failed --limit 50 --json number,title,url -q "$line")
  blocked=$(q "blocked issues" issue list --repo "$R" --state open --label blocked --limit 50 --json number,title,url -q "$line")
  working=$(q "in-progress issues" issue list --repo "$R" --state open --search "label:ready,in-progress" --limit 50 --json number,title,url -q "$line")
  merged=$(q "merged PRs" pr list --repo "$R" --state merged --search "merged:>=${since%%T*}" --limit 50 --json number,title,url,mergedAt \
    -q ".[] | select(.mergedAt >= \"$since\") | \"- [#\(.number)](\(.url)) \(.title)\"")

  errs=$(paste -sd, "$errf" | sed 's/,/, /g')
  n_needs=$(printf '%s\n%s\n' "$needs_i" "$needs_p" | grep -c '^- ' || true)
  n_merged=$(printf '%s\n' "$merged" | grep -c '^- ' || true)
  total_needs=$((total_needs + n_needs))
  total_merged=$((total_merged + n_merged))

  body+=$'\n'"## $repo"$'\n'
  if [ -n "$errs" ]; then
    total_errors=$((total_errors + 1))
    body+=$'\n'"⚠️ _Could not read: ${errs}. This section may be incomplete._"$'\n'
  fi
  [ "$n_needs" -gt 0 ] && body+=$'\n'"**👤 Needs you ($n_needs)**"$'\n'"$needs_i"$'\n'"$needs_p"$'\n'
  [ -n "$failed" ] && body+=$'\n'"**Failed**"$'\n'"$failed"$'\n'
  [ -n "$blocked" ] && body+=$'\n'"**Blocked**"$'\n'"$blocked"$'\n'
  [ -n "$working" ] && body+=$'\n'"**In progress**"$'\n'"$working"$'\n'
  [ -n "$merged" ] && body+=$'\n'"**Merged in the last 24 h**"$'\n'"$merged"$'\n'
  [ "$n_needs" -eq 0 ] && [ -z "$failed" ] && [ -z "$blocked" ] && [ -z "$working" ] && [ -z "$merged" ] && [ -z "$errs" ] && body+="_Nothing new._"$'\n'
done

echo "# 📋 Autonomy digest — $(date -u +'%a %d %b %Y, %H:%M UTC')"
echo
echo "**$total_needs** item(s) need you · **$total_merged** PR(s) merged in the last 24 h."
if [ "$total_errors" -gt 0 ]; then echo; echo "⚠️ **$total_errors** repo(s) could not be fully read: see the warnings below."; fi
echo
echo "To act: open an item labelled 👤 needs-you, answer or decide, then swap the label for \`ready\` (issue) or merge (PR). Pause everything with the repo variable \`AUTONOMY_PAUSED=true\`."
echo "$body"
echo
echo "_Regenerated daily by .github/workflows/digest.yml. Do not edit: changes are overwritten._"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "needs_you=$total_needs" >> "$GITHUB_OUTPUT"
  echo "merged=$total_merged" >> "$GITHUB_OUTPUT"
  echo "errors=$total_errors" >> "$GITHUB_OUTPUT"
fi
