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

The owner leads the product and only makes **business** decisions. Every
technical decision is made by the loop:

- Triage starts work (`ready`), or labels `👤 needs-you` **only** for a business
  question.
- Claude implements on a branch; the PR's own CI runs the verify command.
- `automerge.yml` gates the PR: fixed rules (never `.github/` or secrets, never
  remove tests, migrations additive only and never edit an applied one), then,
  for sensitive paths (`PROTECTED` in `.github/autonomy.env`), an independent
  Claude code + security review. Approve → merge. Problems → sent back to the
  implementer as `@claude` (at most 2 rounds). Business question → owner.
- `hold` stops one merge; the repo variable `AUTONOMY_PAUSED=true` stops all.

`👤 needs-you` is the one label that means "the owner has to act".

## Triage

Decide **auto** unless the issue needs a **business decision** it does not
settle: pricing, charging or plans; what users see or are told (product copy,
legal text, emails); what personal data is collected, kept or shared with third
parties; brand or naming; removing or substantially changing a user-facing
feature; anything with legal or money consequences.

Technical uncertainty is **not** a reason for needs_you: schema design,
migration strategy, libraries, performance trade-offs, refactors, risk. Decide,
and state the choice in the PR. If the issue is vague, write the acceptance
criteria yourself from the code and the issue's intent; ask only when the
intent itself is a business choice. Duplicates are closed. Priority: `p0`
broken for users or data at risk, `p1` wrong or slow but working, `p2` the rest.

**Proposals** (`proposal`): judge their first step the same way. Retro
proposals (changes to these rules) go to the owner.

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

The loop never changes `.github/` (the Claude App cannot push workflows, and the
gate never merges the files that judge it) or secrets. If an issue needs it,
put the exact diff in your comment.

## Decide yourself, and state the decision in the PR

- Schema: additive migrations only (expand/contract): add, backfill, switch
  readers; never drop, rename or retype, and never edit an applied migration.
  Old code must keep working after the migration runs.
- Auth, tokens, permissions: allowed with least privilege and tests; the
  independent reviewer checks security.
- New dependencies: only when they clearly pay off.
- Never read, print or edit secrets or `.env`; never write production data.
- Stop and ask (a comment, no code) **only** for a business decision as defined
  in Triage. Everything else: decide.
- Merging to `main` goes live within minutes (pull-based deployer, after CI and `migrate` pass), so every change must be small, backwards compatible with stored data, and revertable by one commit.
- Tool count and copy: when a tool is added, removed or renamed, update every place CLAUDE.md → "Registered tool set" lists, in all locales.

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
