#!/usr/bin/env bash
# Merge an autonomous PR if it is eligible (AUTONOMY.md, level L2).
# Usage: automerge.sh <pr-number> <sha-that-passed-checks>
#
# Shared by claude.yml (right after it opens a PR and runs `bun run verify` on
# it) and automerge.yml (when CI passes on later commits, e.g. after an
# `@claude` follow-up). Both run the copy from `main`, never the PR's own.
#
# Merges only when: the PR head is still the SHA that passed, the PR carries
# `autonomous` and not `hold`, and no changed file is protected. Otherwise it
# labels the PR `👤 needs-you` (protected paths) or leaves it alone.
set -euo pipefail

pr="$1"
sha="$2"
R="$GITHUB_REPOSITORY"
PROTECTED='^(supabase/|\.github/|AUTONOMY\.md$|CLAUDE\.md$|package\.json$|bun\.lock$|\.env)'

state=$(gh pr view "$pr" --repo "$R" --json state -q .state)
[ "$state" = "OPEN" ] || { echo "PR #$pr is $state"; exit 0; }

head=$(gh pr view "$pr" --repo "$R" --json headRefOid -q .headRefOid)
[ "$head" = "$sha" ] || { echo "Checks passed on $sha but PR head is $head: wait for the newer run"; exit 0; }

labels=$(gh pr view "$pr" --repo "$R" --json labels -q '[.labels[].name]|join(",")')
case ",$labels," in *,autonomous,*) ;; *) echo "Not an autonomous PR"; exit 0;; esac
case ",$labels," in *,hold,*) echo "On hold"; exit 0;; esac

blocked=$(gh pr diff "$pr" --repo "$R" --name-only | grep -E "$PROTECTED" || true)
if [ -n "$blocked" ]; then
  gh pr edit "$pr" --repo "$R" --add-label "👤 needs-you"
  gh pr comment "$pr" --repo "$R" --body "Not auto-merging: touches protected paths, needs a human review."$'\n\n'"$(echo "$blocked" | sed 's/^/- `/; s/$/`/')"
  exit 0
fi

gh pr merge "$pr" --repo "$R" --merge --delete-branch
echo "Merged #$pr"

# GitHub skips closing keywords (`Closes #N`) when the PR was both opened and
# merged by GITHUB_TOKEN, so close the linked issues explicitly.
for issue in $(gh pr view "$pr" --repo "$R" --json closingIssuesReferences -q '.closingIssuesReferences[].number'); do
  if [ "$(gh issue view "$issue" --repo "$R" --json state -q .state)" = "OPEN" ]; then
    gh issue close "$issue" --repo "$R" --reason completed --comment "Done in #$pr."
  fi
done
