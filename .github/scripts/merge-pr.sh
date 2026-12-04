#!/usr/bin/env bash
# Merge a PR (race-tolerant) and close the issues it links.
# Usage: merge-pr.sh <pr>. Env: GH_TOKEN (owner's PAT, so the merge push
# triggers CI on the default branch, which the deployer waits for).
set -euo pipefail
pr="$1"; R="$GITHUB_REPOSITORY"

if ! gh pr merge "$pr" --repo "$R" --merge --delete-branch; then
  sleep "${MERGE_RETRY_SLEEP:-10}"
  [ "$(gh pr view "$pr" --repo "$R" --json state -q .state)" = "MERGED" ] \
    || { echo "::error::merge of #$pr failed"; exit 1; }
  echo "#$pr was merged by another run"
fi
echo "Merged #$pr"

for issue in $(gh pr view "$pr" --repo "$R" --json closingIssuesReferences -q '.closingIssuesReferences[].number'); do
  if [ "$(gh issue view "$issue" --repo "$R" --json state -q .state)" = "OPEN" ]; then
    gh issue close "$issue" --repo "$R" --reason completed --comment "Done in #$pr."
  fi
done
