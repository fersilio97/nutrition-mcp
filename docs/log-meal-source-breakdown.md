# `log_meal` source breakdown

`tool_analytics` has no `source` column: provenance lives on the meal itself
(`meals.source`, one of `label`, `chain`, `barcode`, `estimate`, `import`,
`recipe`; `NULL` means "not recorded", i.e. rows from before the column
existed). So the breakdown reads `meals`, not `tool_analytics`. Counts only, no
user ids or meal text, so it is safe to add to the `metrics` aggregate.

Share of each source over the last 30 days (the baseline for "how many figures
are estimates"):

```sql
select coalesce(source, 'unrecorded') as source,
       count(*) as meals,
       count(distinct user_id) as users,
       round(100.0 * count(*) / sum(count(*)) over (), 1) as pct
from meals
where created_at > now() - interval '30 days'
group by 1
order by meals desc;
```

To publish it in `metrics/nutrition-mcp.json`, add this key to the
`json_build_object` in `.github/workflows/metrics.yml` (the loop cannot edit
`.github/`):

```sql
'meal_sources_30d', (select coalesce(json_agg(s order by s.meals desc), '[]'::json) from (
    select coalesce(source, 'unrecorded') as source, count(*) as meals, count(distinct user_id) as users
    from meals where created_at > now() - interval '30 days' group by 1) s),
```
