#!/usr/bin/env bash
# Mirror a "👤 needs-you" item to the Life Hub inbox, which pings the owner on
# Telegram. No-op unless the HUB_AGENT_TOKEN secret is set in this repo.
# Usage: notify-hub.sh "<title>" "<body>" "<link>"
# Never fails the calling step: the GitHub label is the source of truth.
set -uo pipefail

[ -n "${HUB_AGENT_TOKEN:-}" ] || { echo "HUB_AGENT_TOKEN not set: skipping hub notification"; exit 0; }
url="${HUB_URL:-https://hub.labucu.com}/api/agent/inbox"
repo="${GITHUB_REPOSITORY#*/}"

# The URL goes in `link` (not the body): the inbox makes the title and an
# "Open on GitHub" button of it, and clears the item once the issue/PR closes.
payload=$(jq -n --arg source "$repo" --arg title "$1" --arg body "$2" --arg link "${3:-}" \
  '{source: $source, title: $title, body: $body, link: $link, kind: "todo"}')
# Retry a few times with a growing backoff (HUB_RETRIES attempts, HUB_RETRY_DELAY
# seconds x attempt number); a final failure is an error annotation plus a job
# summary line, but the script still exits 0.
tries="${HUB_RETRIES:-3}"; delay="${HUB_RETRY_DELAY:-5}"
for ((i = 1; i <= tries; i++)); do
  if curl -fsS -m 20 -X POST "$url" \
    -H "Authorization: Bearer $HUB_AGENT_TOKEN" -H 'Content-Type: application/json' \
    -d "$payload" >/dev/null; then
    echo "Posted to hub inbox"; exit 0
  fi
  [ "$i" -lt "$tries" ] && { echo "Hub post failed (attempt $i/$tries), retrying"; sleep $((delay * i)); }
done
echo "::error::Could not post to the hub inbox after $tries attempts: the owner was NOT pinged for: $1"
[ -n "${GITHUB_STEP_SUMMARY:-}" ] \
  && echo "- :x: Hub ping failed after $tries attempts (owner not pinged): $1" >> "$GITHUB_STEP_SUMMARY"
exit 0
