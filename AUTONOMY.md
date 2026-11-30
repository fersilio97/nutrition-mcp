# AUTONOMY.md — rules for unattended work

Read this before working on an issue labelled `ready` or answering an `@claude`
comment. `CLAUDE.md` still applies in full; this file only adds the rules for
running without a human watching.

## Level: L1

Claude works on a branch and replies with a link to a prefilled pull request.
The owner opens, reviews and merges every PR. Claude never merges, never
deploys, and never runs `supabase db push`.

Levels, for reference: `L0` plan only (comment, no code) · `L1` branch + PR link,
human merges · `L2` auto-merge when CI is green and the diff stays inside the
allowlist · `L3` L2 plus automatic deploy.

## Definition of Ready

Work an issue only if it has acceptance criteria. If they are missing or
contradictory, do not write code: reply with proposed criteria and stop.

## Do without asking

- Bug fixes and features inside `src/`, `scripts/`, `public/` and tests.
- New or updated tests for anything you change.
- Copy changes, keeping every locale file in sync (see CLAUDE.md, "Registered
  tool set", for the places a tool count lives).
- Regenerating `public/` pages with `bun run gen:all`.

## Stop and ask in your comment instead

- Anything under `supabase/migrations/`, or any schema change. If a migration is
  truly needed, write it as additive only and say so at the top of your reply.
- Authentication, OAuth, sessions, or the account deletion and data export paths.
- Deleting user data, or changing what data is stored or sent to third parties.
- Adding a runtime dependency, or bumping the server version.
- Secrets or `.env`: never read, print or edit them.
- Anything where the issue and this file or CLAUDE.md disagree.

## Before you finish

1. `bun run verify` passes. It runs `gen:all`, `format:check`, `typecheck` and
   `bun test`, the same as CI. It is also listed in CLAUDE.md → Commands.
2. Your reply lists what changed, the verify result, and anything you were unsure of.
3. Keep the diff to what the issue asks for. Put unrelated findings in your
   reply as suggestions, not in the diff.

## Budget

One issue per run, at most 80 turns and 45 minutes. If verify still fails after
two honest attempts, stop and explain what is failing. The workflow then labels
the issue `blocked`.
