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
curl -fsS -m 20 -X POST "$url" \
  -H "Authorization: Bearer $HUB_AGENT_TOKEN" -H 'Content-Type: application/json' \
  -d "$payload" >/dev/null \
  && echo "Posted to hub inbox" \
  || echo "::warning::Could not post to the hub inbox"
exit 0
