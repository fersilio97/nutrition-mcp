#!/usr/bin/env bash
# Carry out the gate/review decision for an autonomous PR (automerge.yml).
# Env: GH_TOKEN (owner's PAT), PR, ACTION, REASON, VERDICT (review JSON),
#      REVIEW_RESULT, SHA, HUB_AGENT_TOKEN (optional).
# Technical problems go back to the implementer as `@claude` comments (at most
# MAX_ROUNDS); only business questions are put to the owner.
set -euo pipefail
R="$GITHUB_REPOSITORY"
here="$(cd "$(dirname "$0")" && pwd)"
MAX_ROUNDS="${MAX_ROUNDS:-2}"
link="https://github.com/$R/pull/$PR"
title=$(gh pr view "$PR" --repo "$R" --json title -q .title)
issue=$(gh pr view "$PR" --repo "$R" --json closingIssuesReferences -q '.closingIssuesReferences[0].number // empty')

rounds=$(gh pr view "$PR" --repo "$R" --json comments -q '[.comments[] | select(.body | contains("<!-- ai-review:changes"))] | length')

feedback() { # $1 = markdown with the problems
  if [ "$rounds" -ge "$MAX_ROUNDS" ]; then
    gh pr edit "$PR" --repo "$R" --add-label hold
    gh pr comment "$PR" --repo "$R" --body "<!-- ai-review:gave-up -->"$'\n'"Stopped after $MAX_ROUNDS review rounds without converging. Last problems:"$'\n\n'"$1"
    [ -z "$issue" ] || gh issue edit "$issue" --repo "$R" --add-label failed
    bash "$here/notify-hub.sh" "PR #$PR stuck after $MAX_ROUNDS review rounds" "$title — the loop could not converge; it is on hold." "$link"
    exit 0
  fi
  gh pr comment "$PR" --repo "$R" --body "@claude <!-- ai-review:changes round $((rounds + 1)) -->"$'\n'"Independent review, round $((rounds + 1)) of $MAX_ROUNDS. Fix these on this branch, run the verify command, and push:"$'\n\n'"$1"
}

# Merge, and never fail silently: a PR that conflicts with main goes back to the
# implementer (at most MAX_ROUNDS, then hold + owner); any other merge failure is
# put to the owner with its link. Before this, a conflicting PR just sat open.
merge() {
  local rc=0 state=UNKNOWN conflicts n
  bash "$here/merge-pr.sh" "$PR" "${SHA:-}" || rc=$?
  [ "$rc" -eq 0 ] && return 0
  if [ "$rc" -eq 3 ]; then  # head moved after gate/review: not a failure, the new head's chain decides
    echo "PR #$PR head moved past ${SHA:-?}; left for the run on the new head"; exit 0
  fi
  for _ in 1 2 3 4 5 6; do  # GitHub computes mergeability lazily: UNKNOWN at first
    state=$(gh pr view "$PR" --repo "$R" --json mergeable -q .mergeable)
    [ "$state" != UNKNOWN ] && break
    sleep 10
  done
  if [ "$state" != CONFLICTING ]; then
    gh pr edit "$PR" --repo "$R" --add-label "👤 needs-you"
    bash "$here/notify-hub.sh" "PR #$PR could not be merged" "$title — auto-merge failed (mergeable: $state). Merge it by hand or close it." "$link"
    exit 1
  fi
  if gh pr view "$PR" --repo "$R" --json comments \
      -q "[.comments[].body | select(contains(\"<!-- merge-conflict ${SHA}\"))] | length > 0" | grep -q true; then
    echo "Already sent back for conflicts at $SHA"; exit 0
  fi
  conflicts=$(gh pr view "$PR" --repo "$R" --json comments -q '[.comments[].body | select(contains("<!-- merge-conflict "))] | length')
  if [ "$conflicts" -ge "$MAX_ROUNDS" ]; then
    gh pr edit "$PR" --repo "$R" --add-label hold --add-label "👤 needs-you"
    gh pr comment "$PR" --repo "$R" --body "<!-- merge-conflict-gave-up ${SHA} -->"$'\n'"Still conflicts with the default branch after $MAX_ROUNDS attempts to resolve it; left on hold for you."
    [ -z "$issue" ] || gh issue edit "$issue" --repo "$R" --add-label failed
    bash "$here/notify-hub.sh" "PR #$PR has merge conflicts" "$title — the loop could not resolve them; merge main into it by hand or close it." "$link"
    exit 0
  fi
  n=$((conflicts + 1))
  gh pr comment "$PR" --repo "$R" --body "@claude <!-- merge-conflict ${SHA} round $n -->"$'\n'"This PR is approved and CI is green, but it conflicts with the default branch (round $n of $MAX_ROUNDS). Merge the default branch into this branch, resolve the conflicts keeping the intent of both sides, run the verify command, and push."
  exit 0
}

case "$ACTION" in
  merge)
    merge ;;

  rewrite)
    feedback "$REASON" ;;

  deny)
    gh pr edit "$PR" --repo "$R" --add-label hold
    gh pr comment "$PR" --repo "$R" --body "The loop never merges these paths; left on hold."$'\n\n'"$REASON"
    [ -z "$issue" ] || gh issue edit "$issue" --repo "$R" --add-label "👤 needs-you"
    bash "$here/notify-hub.sh" "PR #$PR needs your merge" "$title — it touches paths the loop never merges: $REASON" "$link" ;;

  review)
    v=$(jq -r '.verdict // empty' <<<"${VERDICT:-}" 2>/dev/null || true)
    summary=$(jq -r '.summary // ""' <<<"${VERDICT:-}" 2>/dev/null || true)
    findings=$(jq -r '(.findings // [])[] | "- **\(.severity)** `\(.file)`: \(.problem)\n  Fix: \(.fix)"' <<<"${VERDICT:-}" 2>/dev/null || true)
    case "$v" in
      approve)
        gh pr comment "$PR" --repo "$R" --body "<!-- ai-review:approved ${SHA} -->"$'\n'"**Independent review: approved.** $summary"$'\n\n'"${findings:-No findings.}"
        merge ;;
      changes)
        feedback "$summary"$'\n\n'"$findings" ;;
      business)
        q=$(jq -r '.business_question // ""' <<<"$VERDICT")
        gh pr edit "$PR" --repo "$R" --add-label "👤 needs-you"
        gh pr comment "$PR" --repo "$R" --body "<!-- ai-review:business -->"$'\n'"**Business decision needed** (technically the change is reviewed; this is your call):"$'\n\n'"$q"$'\n\n'"Reply here with your decision and \`@claude\`, or merge as is."
        bash "$here/notify-hub.sh" "Decision needed: $title" "$q" "$link" ;;
      *)
        # Review run failed (API error, timeout) or the verdict is empty/malformed:
        # retry on the next CI run, but at most MAX_ROUNDS error comments, then hold
        # the PR, say so once and tell the owner (otherwise it stays open and silent).
        errors=$(gh pr view "$PR" --repo "$R" --json comments -q '[.comments[] | select(.body | contains("<!-- ai-review:error -->"))] | length')
        if [ "$errors" -ge "$MAX_ROUNDS" ]; then
          if gh pr view "$PR" --repo "$R" --json comments -q '[.comments[] | select(.body | contains("<!-- ai-review:error-gave-up -->"))] | length > 0' | grep -q true; then
            echo "Already gave up on PR #$PR after $errors failed reviews"; exit 0
          fi
          gh pr edit "$PR" --repo "$R" --add-label hold
          gh pr comment "$PR" --repo "$R" --body "<!-- ai-review:error-gave-up -->"$'\n'"The independent review failed $errors times ($REVIEW_RESULT); stopped retrying and left the PR on hold."
          bash "$here/notify-hub.sh" "PR #$PR independent review keeps failing" "$title — the review failed $errors times; it is on hold." "$link"
          exit 0
        fi
        gh pr comment "$PR" --repo "$R" --body "<!-- ai-review:error -->"$'\n'"The independent review did not complete ($REVIEW_RESULT), attempt $((errors + 1)) of $MAX_ROUNDS. Comment \`@claude re-run checks\` or push to retry." ;;
    esac ;;
esac
