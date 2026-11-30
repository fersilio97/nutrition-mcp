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
# From .github/autonomy.env (main's copy), loaded by the calling workflow.
: "${PROTECTED:?PROTECTED must be set (see .github/autonomy.env)}"
here="$(cd "$(dirname "$0")" && pwd)"

state=$(gh pr view "$pr" --repo "$R" --json state -q .state)
[ "$state" = "OPEN" ] || { echo "PR #$pr is $state"; exit 0; }

head=$(gh pr view "$pr" --repo "$R" --json headRefOid -q .headRefOid)
[ "$head" = "$sha" ] || { echo "Checks passed on $sha but PR head is $head: wait for the newer run"; exit 0; }

labels=$(gh pr view "$pr" --repo "$R" --json labels -q '[.labels[].name]|join(",")')
case ",$labels," in *,autonomous,*) ;; *) echo "Not an autonomous PR"; exit 0;; esac
case ",$labels," in *,hold,*) echo "On hold"; exit 0;; esac

blocked=$(gh pr diff "$pr" --repo "$R" --name-only | grep -E "$PROTECTED" || true)
# A PR must not weaken the checks that judge it: deleting or renaming away a
# test file needs the owner, whatever the path.
TESTS='(^|/)(tests?/|__tests__/)|\.test\.[a-z]+$|(^|/)test_[^/]*\.py$|_test\.py$|(^|/)conftest\.py$'
removed=$(gh api "repos/$R/pulls/$pr/files" --paginate \
  -q '.[] | select(.status == "removed" or .status == "renamed") | .previous_filename // .filename' \
  | grep -E "$TESTS" || true)
[ -z "$removed" ] || blocked=$(printf '%s\n%s (test removed)' "$blocked" "$removed" | sed '/^$/d')
if [ -n "$blocked" ]; then
  gh pr edit "$pr" --repo "$R" --add-label "👤 needs-you"
  gh pr comment "$pr" --repo "$R" --body "Not auto-merging: touches protected paths, needs a human review."$'\n\n'"$(echo "$blocked" | sed 's/^/- `/; s/$/`/')"
  title=$(gh pr view "$pr" --repo "$R" --json title -q .title)
  bash "$here/notify-hub.sh" "Review PR #$pr: $title" "Touches protected paths, so it will not auto-merge." "https://github.com/$R/pull/$pr"
  exit 0
fi

# claude.yml and automerge.yml can both reach this point for the same PR (the
# PR's own CI also finishes); whichever loses the race sees it already merged.
if ! gh pr merge "$pr" --repo "$R" --merge --delete-branch; then
  sleep 10
  [ "$(gh pr view "$pr" --repo "$R" --json state -q .state)" = "MERGED" ] \
    || { echo "::error::merge of #$pr failed"; exit 1; }
  echo "#$pr was merged by another run"
fi
echo "Merged #$pr"

# GitHub skips closing keywords (`Closes #N`) when the PR was both opened and
# merged by GITHUB_TOKEN, so close the linked issues explicitly.
for issue in $(gh pr view "$pr" --repo "$R" --json closingIssuesReferences -q '.closingIssuesReferences[].number'); do
  if [ "$(gh issue view "$issue" --repo "$R" --json state -q .state)" = "OPEN" ]; then
    gh issue close "$issue" --repo "$R" --reason completed --comment "Done in #$pr."
  fi
done
