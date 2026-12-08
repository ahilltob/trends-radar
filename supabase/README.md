# Run the collector in Supabase

Supabase Cron wakes an Edge Function, which fetches real feed lists and saves them in the project's private Postgres journal. The computer displaying the demo can be turned off between sessions.

## Start Google

Use a Supabase project and the current Supabase CLI. In the project folder, replace `YOUR_PROJECT_REF` with the reference from the Supabase dashboard.

```sh
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
supabase functions deploy radar-collect --use-api
```

In that project's SQL Editor, run:

```sql
select radar_internal.start_collection('https://YOUR_PROJECT_REF.supabase.co');
```

This starts with Canada and the United States immediately. Each minute, the schedule polls one of 15 groups. Each of the 79 Google feeds is requested once per 15-minute window. A location can return an empty list, an error, or a verified list of topics. Configure only one collector for this catalog. Turn off the optional GitHub Google collector and the local polling process if either is running.

Check successful polls and their topic counts in SQL Editor:

```sql
select payload->>'time' as observed_at, payload->>'locationId' as feed,
       jsonb_array_length(payload->'rows') as topics
from public.trends_radar_events
where payload->>'type' = 'feed' and payload->>'source' = 'google'
  and payload ? 'rows'
order by seq desc limit 10;
```

To diagnose an empty results table, open **Edge Functions → radar-collect → Logs**, and inspect `select * from radar_internal.polls order by claimed_at desc limit 15;`. A finished poll with an error records the upstream failure. A blank `finished_at` means the worker has yet to save a result. Repeated requests for the same group and window share one claim.

## Enable X when ready

In **Edge Functions → Secrets**, set `X_BEARER_TOKEN` and `X_PAID_COLLECTION_ENABLED=true` after setting the spending limit for your X developer app. Re-run the start call with the second argument `true` to enable hourly X polls. Each poll checks the live location directory. If both directory versions are unavailable, it checks the previously documented WOEIDs for the 23 requested places and saves the trend lists that X returns. Halifax requires live directory confirmation. The scheduler collects trend lists. Clicking an X topic in the app requests example posts.

```sql
select radar_internal.start_collection('https://YOUR_PROJECT_REF.supabase.co', true);
```

Run the first, Google-only start command to disable the X schedule. To pause Google and X polling and retain saved snapshots:

```sql
select radar_internal.stop_collection();
```

The database generates its scheduler credential in Supabase Vault. The Node app's server can read the journal with the Supabase server-side credentials described in the project README. The standalone HTML keeps its bundled sample.

The hosted map uses the private journal reader to load saved events in parallel on a cold start. Each group of pages reads up to the same sequence number. Subsequent requests read only newer events. Run `supabase db push` before deploying an updated web server so its reader function is available.

## Collect news headlines

After applying the database migrations, deploy the independent news worker from the project folder.

```sh
supabase functions deploy radar-news --use-api
```

In the project's SQL Editor, start its quarter-hour schedule.

```sql
select radar_internal.start_news_collection('https://YOUR_PROJECT_REF.supabase.co');
```

The first poll runs immediately. Each outlet has its own status in `radar_internal.news_outlet_status`. The database saves the first observed title and URL for each article, its credited author and publisher timestamp when available, and the time the collector first saw it. Returning to the same article in later polls preserves those original timestamps. ABC News links are available for at most seven days from publication or first capture, whichever is earlier. Expired entries are removed on each completed poll. Only their digests are retained to prevent old undated articles from reappearing. News uses the existing private scheduler credential and has a separate pause control.

```sql
select radar_internal.stop_news_collection();
```

## Match headlines to trends

The production matcher runs in the public repository’s **Match saved headlines** GitHub Actions workflow every 15 minutes. It downloads pinned open-weight models, embeds French and English text with multilingual MiniLM, and checks candidate pairs with Qwen locally on the runner. The workflow authenticates to Supabase with its short-lived GitHub identity. The existing Supabase readers still serve the finished comparisons to the map.

```sh
supabase functions deploy radar-collect --use-api
supabase functions deploy radar-news --use-api
supabase functions deploy radar-match-runner --use-api
```

Apply the database migrations, deploy those Edge functions, and enable Actions in the repository. **Actions → Match saved headlines → Run workflow** runs an extra batch. The relay is restricted to the production repository and workflow on `main`. If you fork the app, update the project URL and expected repository identity in the runner and relay before enabling it.

The worker searches in both directions within 24 hours on either side of publication. Google’s related wording and publisher summaries are included where available. It reviews the original wording and verifies that each quoted phrase occurs in the input text. Only the separate X post lookup can request example posts.

For a manual run focused on one publication day, set `from_at`, `to_at`, and a short `expires_at` in the private `radar_internal.match_manual_window` table before starting the workflow. Use Eastern midnight boundaries for the date displayed on the site. Candidate searches and reviews use that window until it expires. Clear the row when the run finishes to restore the regular queue immediately.

Use the following query to see progress. A nonzero pending count is normal while the first batch of saved news and trends is being processed.

```sql
select count(*) filter (where verdict is null) as pending,
       count(*) filter (where verdict = 'match') as matched,
       count(*) filter (where verdict = 'different') as different,
       count(*) filter (where verdict = 'unclear') as unclear
from radar_internal.match_reviews;
```

To pause matching, disable **Match saved headlines** in GitHub Actions. Re-enable it to resume the queue. The existing news and trend collection schedules operate independently.

### Optional hosted X example posts

Google-only hosting needs no X settings. For paid example posts, put `X_PAID_COLLECTION_ENABLED=true` and `X_BEARER_TOKEN` in the web server's private environment as well. Generate a separate cache credential on your computer:

```sh
node -e "const c=require('node:crypto'); const t=c.randomBytes(32).toString('base64url'); console.log('Server token',t); console.log('Database hash',c.createHash('sha256').update(t).digest('hex'))"
```

Save the server token as the private `RADAR_X_CACHE_TOKEN` environment variable. Register only the database hash in the Supabase SQL Editor:

```sql
insert into radar_internal.x_cache_keys(token_hash)
values (decode('YOUR_64_CHARACTER_DATABASE_HASH','hex')) on conflict do nothing;
```

Clicking a live X trend or asking **Why?** about it can retrieve up to ten posts. Both actions share the saved result for that occurrence across web server instances, including an empty list. Replay reads previously saved examples. A network failure after dispatch can leave a lookup awaiting review. The server retains that claim to prevent duplicate paid reads. Check the outcome in X before clearing a specific claim for a new paid attempt.
