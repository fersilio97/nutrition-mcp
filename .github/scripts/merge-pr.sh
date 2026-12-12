#!/usr/bin/env bash
# Merge a PR (race-tolerant) and close the issues it links.
# Usage: merge-pr.sh <pr> [sha]. With <sha> (the commit the gate and review judged)
# the merge is pinned to it (--match-head-commit); if the PR head moved, nothing is
# merged and the exit code is 3 (the chain for the new head decides). Env: GH_TOKEN (owner's PAT, so the merge push
# triggers CI on the default branch, which the deployer waits for).
set -euo pipefail
pr="$1"; sha="${2:-}"; R="$GITHUB_REPOSITORY"
pin=(); [ -z "$sha" ] || pin=(--match-head-commit "$sha")

if ! gh pr merge "$pr" --repo "$R" --merge --delete-branch "${pin[@]}"; then
  if [ -n "$sha" ]; then
    head=$(gh pr view "$pr" --repo "$R" --json headRefOid -q .headRefOid || true)
    if [ -n "$head" ] && [ "$head" != "$sha" ]; then
      echo "::warning::#$pr head moved to $head; $sha was gated and reviewed. Not merging; the run for the new head decides."
      exit 3
    fi
  fi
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
