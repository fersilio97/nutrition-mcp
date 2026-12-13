#!/usr/bin/env bash
# Decide what happens to an autonomous PR whose CI just passed. Deterministic:
# no model involved. Usage: gate.sh <pr> <sha-that-passed-CI>
# Env: GH_TOKEN, GITHUB_REPOSITORY, and from .github/autonomy.env (main's copy):
#   PROTECTED   sensitive paths → independent AI review before merge
#   HARD_DENY   paths the loop never merges (workflows, secrets)
#   MIGRATIONS  migration directories (regex) → SQL guard
# Writes to $GITHUB_OUTPUT:
#   action = skip | merge | review | rewrite | deny
#   reason = (multi-line) why, for the comment that follows
set -euo pipefail

pr="$1"; sha="$2"; R="$GITHUB_REPOSITORY"
out="${GITHUB_OUTPUT:-/dev/stdout}"
say() { # action, reason
  echo "action=$1" >> "$out"
  { echo "reason<<__EOF__"; printf '%s\n' "$2"; echo "__EOF__"; } >> "$out"
  echo "gate: $1 — $2"
  exit 0
}

state=$(gh pr view "$pr" --repo "$R" --json state,headRefOid,labels \
  -q '"\(.state)|\(.headRefOid)|\([.labels[].name]|join(","))"')
IFS='|' read -r st head labels <<<"$state"
[ "$st" = "OPEN" ] || say skip "PR is $st"
[ "$head" = "$sha" ] || say skip "CI passed on $sha but head is now $head"
case ",$labels," in *,autonomous,*) ;; *) say skip "not an autonomous PR";; esac
case ",$labels," in *,hold,*) say skip "on hold";; esac

files=$(gh api "repos/$R/pulls/$pr/files" --paginate -q '.[] | "\(.status)\t\(.filename)\t\(.previous_filename // "")"')
names=$(cut -f2 <<<"$files")

# 1. Never: workflow files and secrets.
deny=$(grep -E "${HARD_DENY:-^\.github/|(^|/)\.env$|(^|/)\.env\.(local|prod|production|dev|development|staging|test)$}" <<<"$names" || true)
[ -z "$deny" ] || say deny "Touches paths the loop never merges:"$'\n'"$(sed 's/^/- `/; s/$/`/' <<<"$deny")"

# 2. Tests may not be removed (a PR must not weaken the checks that judge it).
TESTS='(^|/)(tests?/|__tests__/)|\.test\.[a-z]+$|(^|/)test_[^/]*\.py$|_test\.py$|(^|/)conftest\.py$'
gone=$(awk -F'\t' '$1=="removed"||$1=="renamed"{print ($3!=""?$3:$2)}' <<<"$files" | grep -E "$TESTS" || true)
[ -z "$gone" ] || say rewrite "Removes or renames test files. Keep the tests (adapt them instead):"$'\n'"$(sed 's/^/- `/; s/$/`/' <<<"$gone")"

# 2b. Modified tests may not be weakened: no added skip markers, and no net loss of
# test cases or assertion lines (judged from each file's patch; moving a check keeps
# the count, so only a real net removal trips it).
SKIPS='\.skip|skip[A-Za-z]*\(|@[A-Za-z_.]*(skip|xfail)|pytest\.mark\.(skip|xfail)|(^|[^[:alnum:]_])(xit|xdescribe|xtest)\(|t\.Skip'
CHECKS='(^|[^[:alnum:]_])(assert[A-Za-z_]*|expect|it|test|def test_[A-Za-z0-9_]*)[[:space:](.]|\.should|\bassert\b'
weak=""
while IFS= read -r f; do
  [ -n "$f" ] || continue
  patch=$(gh api "repos/$R/pulls/$pr/files" --paginate -q ".[] | select(.filename == \"$f\") | .patch // \"\"")
  plus=$(grep '^+' <<<"$patch" | sed 's/^+//' || true)
  minus=$(grep '^-' <<<"$patch" | sed 's/^-//' || true)
  if grep -qE "$SKIPS" <<<"$plus"; then weak="$weak- \`$f\` (adds a skip marker)"$'\n'; continue; fi
  a=$(grep -cE "$CHECKS" <<<"$plus" || true); r=$(grep -cE "$CHECKS" <<<"$minus" || true)
  [ "${r:-0}" -le "${a:-0}" ] || weak="$weak- \`$f\` (removes $r test/assertion lines, adds $a)"$'\n'
done < <(awk -F'\t' '$1!="added"&&$1!="removed"&&$1!="renamed"{print $2}' <<<"$files" | grep -E "$TESTS" || true)
[ -z "$weak" ] || say rewrite "Weakens existing tests (skip markers, or fewer test cases/assertions than before). Keep the checks as strong as they were:"$'\n'"${weak%$'\n'}"

# 3. Migrations: additive only, and never rewrite an existing migration.
if [ -n "${MIGRATIONS:-}" ]; then
  edited=$(awk -F'\t' '$1!="added"{print $2}' <<<"$files" | grep -E "$MIGRATIONS" || true)
  [ -z "$edited" ] || say rewrite "Edits or removes an existing migration (already applied in production). Add a new migration instead:"$'\n'"$(sed 's/^/- `/; s/$/`/' <<<"$edited")"
  added=$(awk -F'\t' '$1=="added"{print $2}' <<<"$files" | grep -E "$MIGRATIONS" || true)
  if [ -n "$added" ]; then
    patch=$(gh api "repos/$R/pulls/$pr/files" --paginate -q ".[] | select(.filename | test(\"$MIGRATIONS\")) | .patch // \"\"" \
      | grep '^+' | sed 's/^+//' | sed 's/--.*$//' | tr '[:upper:]' '[:lower:]')
    bad=$(grep -nE 'drop[[:space:]]+(table|column|schema|database)|truncate|alter[[:space:]]+table[^;]*rename|rename[[:space:]]+(to|column)|alter[[:space:]]+column[^;]*(type|set[[:space:]]+data[[:space:]]+type)' <<<"$patch" || true)
    del=$(grep -nE 'delete[[:space:]]+from' <<<"$patch" | grep -v 'where' || true)
    [ -z "$bad$del" ] || say rewrite "Migration is not additive (destructive statements are not allowed; use expand/contract: add the new thing, backfill, switch readers, and leave removal for later):"$'\n'"$(printf '%s\n%s' "$bad" "$del" | sed '/^$/d; s/^/    /')"
  fi
fi

# 4. Sensitive paths (or a run that errored) → independent review; else merge.
case ",$labels," in *,review-required,*) say review "The implementing run ended with an error after pushing: check the change is complete.";; esac
sensitive=$(grep -E "${PROTECTED:-^$}" <<<"$names" || true)
[ -z "$sensitive" ] || say review "Sensitive paths changed:"$'\n'"$(sed 's/^/- `/; s/$/`/' <<<"$sensitive")"
say merge "No sensitive paths; CI passed."
