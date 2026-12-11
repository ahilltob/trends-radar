-- Everything, including pg_net's initial request, is rolled back. No paid or
-- public feed is contacted by this test.
begin;
do $test$
declare
  token text;
  slot timestamptz;
  written integer;
  event jsonb;
  summary jsonb := '{"ok":1,"failed":0,"skipped":0,"error":null}';
begin
  if exists (select 1 from cron.job where jobname like 'trends-radar-%') then
    raise exception 'Migration scheduled work without opting in';
  end if;
  perform radar_internal.start_collection('https://fixture.supabase.co');
  if (select count(*) from cron.job where jobname = 'trends-radar-google' and active) <> 1
    or exists (select 1 from cron.job where jobname = 'trends-radar-x') then
    raise exception 'Google-only startup schedules the wrong sources';
  end if;
  select decrypted_secret into strict token from vault.decrypted_secrets where name = 'trends_radar_cron_token';
  if public.claim_trends_radar_poll('x',0,token) is not null then raise exception 'X was enabled by default'; end if;
  begin
    perform public.claim_trends_radar_poll('google',0,'unauthorized');
    raise exception 'Bad cron token was accepted';
  exception when insufficient_privilege then null;
  end;
  slot := public.claim_trends_radar_poll('google',0,token);
  if slot is null or public.claim_trends_radar_poll('google',0,token) is not null then
    raise exception 'Duplicate claim accepted or initial claim missing';
  end if;
  event := jsonb_build_object('type','feed','source','google','locationId','CA',
    'time',clock_timestamp(),'rows',jsonb_build_array(jsonb_build_object('title','Fixture')));
  perform public.finish_trends_radar_poll('google',0,slot,jsonb_build_array(event),summary,'CA,US');
  perform public.finish_trends_radar_poll('google',0,slot,jsonb_build_array(event),summary,'CA,US');
  select count(*) into written from public.trends_radar_events where payload = event;
  if written <> 1 or (select count(*) from public.trends_radar_events
    where payload->>'type' = 'cycle' and (payload->>'ok')::int = 1 and payload->>'state' = 'collecting') <> 1 then
    raise exception 'Repeat finish must save only one feed and one partial-cycle summary';
  end if;
  perform radar_internal.stop_collection();
  if public.claim_trends_radar_poll('google',1,token) is not null
     or exists (select 1 from cron.job where jobname like 'trends-radar-%') then
    raise exception 'Stop did not remove the schedule';
  end if;
end;
$test$;
set local role anon;
do $test$
begin
  begin
    perform seq from public.trends_radar_events;
    raise exception 'Anonymous access to collected data is open';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.append_trends_radar_events('[]'::jsonb);
    raise exception 'Anonymous write access is open';
  exception when insufficient_privilege then null;
  end;
end;
$test$;
rollback;

\ir x-post-cache.sql
\ir x-post-episodes.sql
\ir x-post-cache-states.sql
\ir journal-pages.sql
\ir live-snapshot.sql
\ir replay-ranks.sql
\ir news-headlines.sql
\ir match-grants.sql
\ir match-runner.sql
\ir match-directions.sql
\ir match-manual-window.sql
\ir ask-budget.sql
\ir ask-evidence.sql
\ir ask-verified-cache.sql
