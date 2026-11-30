#!/usr/bin/env bash
# Load .github/autonomy.env and expose it as step outputs (lower-case keys).
# Usage in a workflow step:  - id: cfg
#                              run: bash .github/scripts/config.sh
# Also exports today's ISO weekday as `weekday`, and for each *_DAYS key a
# matching `<name>_today` = true/false.
set -euo pipefail

file="${1:-.github/autonomy.env}"
[ -f "$file" ] || { echo "::error::$file not found"; exit 1; }

set -a
# shellcheck disable=SC1090
source "$file"
set +a

out="${GITHUB_OUTPUT:-/dev/stdout}"
keys=(SETUP_BUN SETUP_PYTHON INSTALL_CMD VERIFY_CMD ALLOWED_TOOLS SCOUT_TOOLS PROTECTED HARD_DENY MIGRATIONS MIGRATE_CMD BACKUP_SCHEMAS
      SCOUT_ENABLED SCOUT_DAYS STRATEGY_ENABLED STRATEGY_DAYS RETRO_ENABLED RETRO_DAYS
      DIGEST_ENABLED DIGEST_REPOS GLOBAL_STRATEGY_ENABLED GLOBAL_STRATEGY_DAYS GLOBAL_REPOS)
for k in "${keys[@]}"; do
  v="${!k-}"
  case "$v" in *$'\n'*) echo "::error::$k must be a single line"; exit 1;; esac
  echo "$(tr '[:upper:]' '[:lower:]' <<<"$k")=$v" >> "$out"
done

wd=$(date -u +%u)
echo "weekday=$wd" >> "$out"
for name in SCOUT STRATEGY RETRO GLOBAL_STRATEGY; do
  days_var="${name}_DAYS"
  today=false
  for d in ${!days_var-}; do [ "$d" = "$wd" ] && today=true; done
  echo "$(tr '[:upper:]' '[:lower:]' <<<"$name")_today=$today" >> "$out"
done
