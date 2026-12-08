-- "Pro integrations" fake door: one row per signed-in user who clicked
-- "I want this" on the dashboard card. User id + timestamp only.
-- Additive only. Apply with `supabase db push` BEFORE merging (merging deploys).
--
-- Primary key on user_id: a repeat click is a no-op, so distinct clickers
-- and rows are the same number.
--
-- Read it (distinct clickers over 7 days):
--
--     select count(distinct user_id)
--     from public.pro_interest_clicks
--     where clicked_at > now() - interval '7 days';

create table if not exists public.pro_interest_clicks (
    user_id uuid primary key references auth.users(id) on delete cascade,
    clicked_at timestamptz not null default now()
);

alter table public.pro_interest_clicks enable row level security;
-- No policy for anon/authenticated: only the server (service role) touches it.
