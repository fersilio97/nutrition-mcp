#!/usr/bin/env bash
# File the findings a scout or strategist returned as issues.
# Usage: file-findings.sh <label>[,<label>…] "<who filed it>"
# Env:   OUT  structured output JSON: {"findings":[{title,kind,body,evidence,acceptance_criteria}]}
#        NEW  max issues to file
#        GH_TOKEN  the owner's PAT, so `issues: opened` triggers triage.yml
# Skips any title already present in $RUNNER_TEMP/scout/existing-issues.txt.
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

filed=0
for i in $(seq 0 $((n - 1))); do
  [ "$filed" -lt "${NEW:-3}" ] || break
  f=$(jq -c ".findings[$i]" <<<"$OUT")
  title=$(jq -r .title <<<"$f")
  if grep -qiF -- "] $title" "$existing"; then echo "Exists, skipping: $title"; continue; fi
  jq -r --arg who "$who" '"### What and why\n\(.body)\n\n### Evidence\n\(.evidence)\n\n### Acceptance criteria\n\(.acceptance_criteria)\n\n_Filed by the \($who) (\(.kind))._"' <<<"$f" > "$RUNNER_TEMP/finding.md"
  gh issue create --repo "$R" --title "$title" --body-file "$RUNNER_TEMP/finding.md" "${label_args[@]}"
  echo "#? [OPEN] $title" >> "$existing"
  filed=$((filed + 1))
done
echo "Filed $filed issue(s)"
