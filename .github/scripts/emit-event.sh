#!/usr/bin/env bash
# Tell the Life Hub AI Office that a role of the loop started or finished work.
# Usage: emit-event.sh <role> <state> "<message>" [link]
#   role   triage | implementer | gate | reviewer | release | scout | strategist | …
#          (rooms and names: life-hub app/office.py ROLES)
#   state  started | done | failed | waiting, or a GitHub job.status
#          (success → done, failure/cancelled → failed)
# The link defaults to this workflow run. No-op unless HUB_AGENT_TOKEN is set;
# never fails the calling step (the office is a view, not part of the loop).
set -uo pipefail

[ -n "${HUB_AGENT_TOKEN:-}" ] || { echo "HUB_AGENT_TOKEN not set: skipping office event"; exit 0; }
role="${1:?role}"; state="${2:?state}"; msg="${3:-}"
case "$state" in
  success|skipped) state=done ;;
  failure|cancelled) state=failed ;;
  started|done|failed|waiting) ;;
  *) state=done ;;
esac
repo="${GITHUB_REPOSITORY#*/}"
run="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"
link="${4:-$run}"

payload=$(jq -n --arg role "$role" --arg repo "$repo" --arg state "$state" \
  --arg msg "${msg:0:480}" --arg link "$link" --arg ref "${GITHUB_RUN_ID:-}" \
  '{source: "loop", role: $role, repo: $repo, state: $state, message: $msg, link: $link, ref: $ref}')
curl -fsS -m 15 -X POST "${HUB_URL:-https://hub.labucu.com}/api/agent/events" \
  -H "Authorization: Bearer $HUB_AGENT_TOKEN" -H 'Content-Type: application/json' \
  -d "$payload" >/dev/null \
  && echo "office: $role $state" \
  || echo "::warning::Could not post the office event"
exit 0
