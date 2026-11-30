# AUTONOMY.md — rules for unattended work

Read this before working on an issue labelled `ready` or answering an `@claude`
comment. `CLAUDE.md` still applies in full; this file only adds the rules for
running without a human watching.

## Context

Used by the scout and the weekly strategist to ground proposals.

- **This project.** A fork (MIT, upstream author akutishevsky) of an MCP server
  for personal nutrition tracking, self-hosted by the owner at
  `nutrition.labucu.com` on a home server. The upstream owns the
  `nutrition-mcp.com` domain, brand and registry listing; this fork does not.
  Any commercial proposal must work under that: new name and domain, MIT
  attribution kept, and no reuse of the upstream's hosted service or brand.
- **Users today.** The owner and family; the public site and registry listing
  are the upstream's.
- **Sibling apps** (same owner, see the cross-repo digest):
    - `loom` — the household's single food database (recipes, weekly meal plan,
      preferences; Bun + Supabase). Its outputs include this app, KitchenOwl and
      Google Calendar. Meals planned in loom are natural input for meal logging here.
    - `life-hub` — the owner's command center (FastAPI + SQLite + Telegram bot):
      habits, an agent inbox for approvals, an activity feed, and its own AI team.
      Agents report there via its Agent API.
    - `kitchenowl-groceries` — shopping lists and expenses with a Telegram bridge.
- **Deploy.** Automatic (L3): a pull-based deployer on the home server
  (fersilio97/dev-harness `deploy/pull-deploy.sh`, cron every 5 minutes)
  deploys each new `main` commit once its CI passed, health-checks
  `nutrition.labucu.com` and rolls back on failure. It stops and pings the
  owner when the incoming diff touches `supabase/migrations/` (migrations go
  first, by hand). See CLAUDE.md → Deploying.

## Level: L3 (L2 + automatic deploy)

Every new issue goes through triage (`.github/workflows/triage.yml`), which
either labels it `ready` (work starts by itself) or `👤 needs-you` (the owner
decides). For `ready` issues Claude works on a branch; the workflow opens the PR
(label `autonomous`), runs `bun run verify` on it in a read-only job and merges
it (later commits: once CI is green, via `.github/workflows/automerge.yml`;
rules in `.github/scripts/automerge.sh`). It does not merge, and labels the PR
`👤 needs-you` instead, when the diff touches a protected path: `supabase/`,
`.github/`, `AUTONOMY.md`, `CLAUDE.md`, `package.json`, `bun.lock`, `.env*`.
The owner can stop any merge with the `hold` label, and everything with the
repo variable `AUTONOMY_PAUSED=true`. Claude itself never merges, never
deploys, and never runs `supabase db push`. **Merging to `main` goes live within
minutes**, so every change must be small, backwards compatible with the data
already stored, and safe to roll back by reverting one commit.

So keep each change small and inside the issue: `bun run verify` is the only
gate before it lands on `main`.

`👤 needs-you` is the one label that means "the owner has to act". Use it,
never anything else, for that meaning.

Levels, for reference: `L0` plan only (comment, no code) · `L1` branch + PR link,
human merges · `L2` auto-merge when CI is green and the diff stays inside the
allowlist · `L3` L2 plus automatic deploy.

## Triage

Decide **auto** only if all of these hold:

- The result can be checked mechanically: a test that fails before and passes
  after, a typecheck or format error, dead or duplicated code, a wrong doc
  statement, a broken link, or a copy fix whose correct text is unambiguous.
- It fits in one small PR, inside the "Do without asking" areas below.
- It needs no product, UX, pricing, data-model or naming choice that the issue
  leaves open.

Everything else is **needs_you**, in particular:

- Anything in "Stop and ask" below, or that would touch a protected path.
- New features or behaviour changes a user would notice, unless the issue
  spells out the exact behaviour.
- Performance changes that `bun run verify` cannot measure (no benchmark or
  test proves the gain).
- Issues that are vague, contradictory, or bundle several unrelated changes.

When unsure, choose needs_you. Priority: `p0` broken for users or data at risk,
`p1` wrong or slow but working, `p2` everything else.

**Proposals** (`proposal` label, from the strategist): judge only the first
step in their acceptance criteria. It is auto when that step alone meets the
rules above and commits the owner to no pricing, product-direction, data-model
or naming choice. Retro proposals change the loop's own rules and always wait.

## Definition of Ready

Work an issue only if it has acceptance criteria. If they are missing or
contradictory, do not write code: reply with proposed criteria and stop.

## Do without asking

- Bug fixes and features inside `src/`, `scripts/`, `public/` and tests.
- New or updated tests for anything you change.
- Copy changes, keeping every locale file in sync (see CLAUDE.md, "Registered
  tool set", for the places a tool count lives).
- Regenerating `public/` pages with `bun run gen:all`.

## Cannot be done from a run

The Claude GitHub App cannot push changes to `.github/workflows/` (GitHub
requires a `workflows` permission it does not have). For such issues, make the
change locally, run the verify command, and put the exact diff in your comment
so the owner can apply it; the issue is then labelled `👤 needs-you`.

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
