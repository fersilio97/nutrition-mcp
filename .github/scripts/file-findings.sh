#!/usr/bin/env bash
# File the findings a scout or strategist returned as issues.
# Usage: file-findings.sh <label>[,<label>…] "<who filed it>"
# Env:   OUT  structured output JSON: {"findings":[{title,kind,body,evidence,acceptance_criteria}]}
#        NEW  max issues to file
#        GH_TOKEN  the owner's PAT, so `issues: opened` triggers triage.yml
# Skips any title already present in $RUNNER_TEMP/scout/existing-issues.txt (lines look like
# "#12 [OPEN] Title"): the whole title must match, case-insensitively. Findings with an
# empty, whitespace-only or missing title are rejected and logged.
set -euo pipefail

labels="$1"
who="$2"
R="$GITHUB_REPOSITORY"
existing="$RUNNER_TEMP/scout/existing-issues.txt"
[ -f "$existing" ] || : > "$existing"

[ -n "${OUT:-}" ] || OUT='{"findings":[]}'
n=$(jq '.findings | length' <<<"$OUT")
echo "Returned $n finding(s)"

label_args=()
IFS=',' read -ra ls <<<"$labels"
for l in "${ls[@]}"; do label_args+=(--label "$l"); done

# Existing titles only (drop the "<repo>#<n> [STATE] " prefix), one per line, for whole-line matching.
titles="$RUNNER_TEMP/existing-titles.txt"
sed -E 's/^[^ ]* \[[A-Za-z]+\] //' "$existing" > "$titles"

filed=0
skipped=0
rejected=0
for i in $(seq 0 $((n - 1))); do
  [ "$filed" -lt "${NEW:-3}" ] || break
  f=$(jq -c ".findings[$i]" <<<"$OUT")
  title=$(jq -r 'if (.title | type) == "string" then .title else "" end' <<<"$f")
  title=$(sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' <<<"$title")
  if [ -z "$title" ]; then echo "Rejected finding $i: empty or missing title"; rejected=$((rejected + 1)); continue; fi
  if grep -qixF -- "$title" "$titles"; then echo "Exists, skipping: $title"; skipped=$((skipped + 1)); continue; fi
  jq -r --arg who "$who" '"### What and why\n\(.body)\n\n### Evidence\n\(.evidence)\n\n### Acceptance criteria\n\(.acceptance_criteria)\n\n_Filed by the \($who) (\(.kind))._"' <<<"$f" > "$RUNNER_TEMP/finding.md"
  gh issue create --repo "$R" --title "$title" --body-file "$RUNNER_TEMP/finding.md" "${label_args[@]}"
  echo "#? [OPEN] $title" >> "$existing"
  echo "$title" >> "$titles"
  filed=$((filed + 1))
done
echo "Filed $filed issue(s), skipped $skipped duplicate(s), rejected $rejected invalid"
