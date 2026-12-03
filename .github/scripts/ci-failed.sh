#!/usr/bin/env bash
# A claude/* PR whose CI failed goes back to the implementer as an `@claude`
# comment with the failing output (at most MAX_ROUNDS); after that it is put on
# hold and the owner is told. automerge.yml only gates green PRs, so without
# this a red PR would wait forever.
# Env: GH_TOKEN (owner's PAT: its comment re-triggers claude.yml), PR, SHA,
#      LOG_FILE (failing CI output, may be empty), HUB_AGENT_TOKEN (optional).
set -euo pipefail
R="$GITHUB_REPOSITORY"
here="$(cd "$(dirname "$0")" && pwd)"
MAX_ROUNDS="${MAX_ROUNDS:-2}"
link="https://github.com/$R/pull/$PR"

view=$(gh pr view "$PR" --repo "$R" --json title,labels,comments,closingIssuesReferences)
title=$(jq -r .title <<<"$view")
issue=$(jq -r '.closingIssuesReferences[0].number // empty' <<<"$view")
if jq -e '[.labels[].name] | index("hold")' <<<"$view" >/dev/null; then
  echo "PR #$PR is on hold: leaving it"; exit 0
fi
if jq -e --arg m "<!-- ci-failed $SHA" '[.comments[].body | select(contains($m))] | length > 0' <<<"$view" >/dev/null; then
  echo "Already sent back for $SHA (CI re-run)"; exit 0
fi
rounds=$(jq '[.comments[].body | select(contains("<!-- ci-failed "))] | length' <<<"$view")

log="(the failing output could not be read; open the run from the PR's checks)"
if [ -s "${LOG_FILE:-}" ]; then
  log=$(tail -n 60 "$LOG_FILE" | cut -c1-300 | sed 's/```/` ` `/g')
fi
fence=$'```\n'"$log"$'\n```'

if [ "$rounds" -ge "$MAX_ROUNDS" ]; then
  gh pr edit "$PR" --repo "$R" --add-label hold
  gh pr comment "$PR" --repo "$R" --body "<!-- ci-failed-gave-up $SHA -->"$'\n'"CI still fails after $MAX_ROUNDS rounds of fixes; left on hold. Last failing output:"$'\n\n'"$fence"
  [ -z "$issue" ] || gh issue edit "$issue" --repo "$R" --add-label blocked
  bash "$here/notify-hub.sh" "PR #$PR: CI still red after $MAX_ROUNDS fixes" "$title — the loop could not make CI pass; it is on hold." "$link"
  exit 0
fi
n=$((rounds + 1))
gh pr comment "$PR" --repo "$R" --body "@claude <!-- ci-failed $SHA round $n -->"$'\n'"CI failed on \`${SHA:0:7}\` (round $n of $MAX_ROUNDS). Read the failing output below, fix the cause on this branch (never by weakening or skipping tests), run the verify command, and push."$'\n\n'"$fence"
