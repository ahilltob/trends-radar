begin;
set local time zone 'UTC';
-- Exercise the private writer and read paths without scheduling a job or
-- publishing a request. Fixture data and credentials are rolled back.
select set_config('radar.test_news_reader',
  translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_'),true) is not null;
insert into radar_internal.reader_keys values(sha256(convert_to(current_setting('radar.test_news_reader'),'UTF8')));
insert into radar_internal.news_schedule(project_url,enabled,claimed_slot,finished_slot)
  values('https://example.supabase.co',true,'2003-05-01 00:00Z',null)
  on conflict(singleton) do update set enabled=true,claimed_slot=excluded.claimed_slot,finished_slot=null;
set local role anon;
do $test$
begin
  perform set_config('request.headers','{}',true);
  begin
    perform public.read_trends_radar_news('2003-05-01','2003-05-02');
    raise exception 'Public headline reader did not require credential';
  exception when insufficient_privilege then null; end;
  begin
    perform public.finish_trends_radar_news('2003-05-01','[]');
    raise exception 'Public headline writer is open';
  exception when insufficient_privilege then null; end;
  begin
    perform id from radar_internal.news_headlines;
    raise exception 'Public access to headline table is open';
  exception when insufficient_privilege then null; end;
end;
$test$;
set local role service_role;
do $test$
declare
  first_batch jsonb := '[{"outletId":"test-news","observedAt":"2003-05-01T09:00:00Z","headlines":[
    {"title":"Published fixture","url":"https://example.com/fixture-news","publishedAt":"2003-05-01T08:30:00Z"},
    {"title":"Undated fixture","url":"https://example.com/fixture-late","publishedAt":null}]}]';
begin
  begin
    perform public.claim_trends_radar_news('invalid');
    raise exception 'Unauthenticated scheduler claimed a poll';
  exception when insufficient_privilege then null; end;
  perform public.finish_trends_radar_news('2003-05-01',first_batch);
  perform public.finish_trends_radar_news('2003-05-01',first_batch);
  if jsonb_array_length(public.read_trends_radar_news('2003-05-01','2003-05-02')->'headlines')<>2 then
    raise exception 'Service role reader, idempotency or undated fallback failed';
  end if;
end;
$test$;
reset role;
update radar_internal.news_schedule set claimed_slot='2003-05-01 00:15Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 00:15Z','[
  {"outletId":"test-news","observedAt":"2003-05-01T09:15:00Z","headlines":[
   {"title":"Changed after first observation","author":"Fixture Writer","url":"https://example.com/fixture-news","publishedAt":"2003-05-01T09:13:00Z"}]},
  {"outletId":"test-other","observedAt":"2003-05-01T09:15:01Z","error":"Feed unavailable"}]');
reset role;
update radar_internal.news_schedule set claimed_slot='2003-05-01 00:30Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 00:30Z','[
  {"outletId":"test-news","observedAt":"2003-05-01T09:30:01Z","error":"Feed unavailable"}]');
set local role anon;
do $test$
declare
  report jsonb;
  item jsonb;
  outlet jsonb;
begin
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',current_setting('radar.test_news_reader'))::text,true);
  report := public.read_trends_radar_news('2003-05-01 08:30Z','2003-05-01 09:00Z');
  if jsonb_array_length(report->'headlines')<>1 or (report->>'truncated')::boolean then raise exception 'Half-open window failed'; end if;
  item := report->'headlines'->0;
  if item->>'title'<>'Published fixture' or item->>'author' is distinct from 'Fixture Writer' or (item->>'firstSeenAt')::timestamptz<>timestamptz '2003-05-01 09:00Z'
     or (item->>'publishedAt')::timestamptz<>timestamptz '2003-05-01 08:30Z' then raise exception 'Article history changed'; end if;
  select value into strict outlet from jsonb_array_elements(report->'status') where value->>'outletId'='test-news';
  if outlet->>'error'<>'Feed unavailable' or (outlet->>'lastSuccessAt')::timestamptz<>timestamptz '2003-05-01 09:15Z' then
    raise exception 'Last known successful poll was lost';
  end if;
  report := public.read_trends_radar_news('2003-04-25','2003-04-26');
  select value into strict outlet from jsonb_array_elements(report->'status') where value->>'outletId'='test-news';
  if (outlet->>'latestPublishedAt')::timestamptz is distinct from timestamptz '2003-05-01 08:30Z'
     or outlet->'latestHeadline' is distinct from item then
    raise exception 'Quiet day lost the latest dated headline or its metadata';
  end if;
  select value into strict outlet from jsonb_array_elements(report->'status') where value->>'outletId'='test-other';
  if outlet->'latestHeadline' is distinct from 'null'::jsonb or outlet->'latestPublishedAt' is distinct from 'null'::jsonb then
    raise exception 'Never-successful outlet had a publication date or headline';
  end if;
  begin
    perform public.read_trends_radar_news('2003-05-01','2003-05-09');
    raise exception 'Unbounded date window accepted';
  exception when invalid_parameter_value then null; end;
end;
$test$;
reset role;
-- Even between polls, expired ABC content cannot be retrieved for a past day.
insert into radar_internal.news_headlines(id,outlet_id,title,url,published_at,first_seen_at) values
  ('fixture-undated-digest','abc-news','Expired fixture','https://example.com/expired',null,now()-interval '7 days'),
  ('fixture-expired-dated','abc-news','Expired dated fixture','https://example.com/expired-dated',now(),now()-interval '7 days'),
  ('fixture-future-dated','abc-news','Future fixture','https://example.com/future-dated',now()+interval '1 day',now());
insert into radar_internal.news_outlet_status(outlet_id,last_attempt_at)
  values('abc-news',now()) on conflict(outlet_id) do nothing;
set local role service_role;
do $test$ begin
  if exists(select 1 from jsonb_array_elements(public.read_trends_radar_news(now()-interval '8 days',now()-interval '6 days')->'headlines') r
    where r->>'id'='fixture-undated-digest') then raise exception 'Expired publisher metadata returned'; end if;
  if exists(select 1 from jsonb_array_elements(public.read_trends_radar_news(now()-interval '1 day',now())->'status') s
      where s->'latestHeadline'->>'id' in ('fixture-undated-digest','fixture-expired-dated','fixture-future-dated')) then
    raise exception 'Unavailable publisher metadata exposed in outlet summaries';
  end if;
end; $test$;
reset role;
update radar_internal.news_schedule set claimed_slot='2003-05-01 00:45Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 00:45Z',jsonb_build_array(
  jsonb_build_object('outletId','abc-news','observedAt',now(),'error','Feed unavailable')));
reset role;
do $test$ begin
  if exists(select 1 from radar_internal.news_headlines where id='fixture-undated-digest')
     or not exists(select 1 from radar_internal.expired_news_ids where id='fixture-undated-digest') then
    raise exception 'Publisher expiry failed during a failed poll';
  end if;
end; $test$;
update radar_internal.news_schedule set claimed_slot='2003-05-01 01:00Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 01:00Z',jsonb_build_array(
  jsonb_build_object('outletId','abc-news','observedAt',now(),'headlines',jsonb_build_array(
    jsonb_build_object('title','Archived fixture','url','https://example.com/fixture-archive','publishedAt',now()-interval '8 days')))));
reset role;
update radar_internal.news_schedule set claimed_slot='2003-05-01 01:15Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 01:15Z',jsonb_build_array(
  jsonb_build_object('outletId','abc-news','observedAt',now(),'headlines',jsonb_build_array(
    jsonb_build_object('title','Undated reappearance','url','https://example.com/fixture-archive','publishedAt',null)))));
reset role;
do $test$ begin
  if exists(select 1 from radar_internal.news_headlines where url='https://example.com/fixture-archive') then
    raise exception 'Old publisher items reappeared after being removed';
  end if;
end; $test$;
set local role anon;
do $test$ begin
  begin
    perform public.lookup_trends_radar_publications('ctv-news',array['https://example.com/ctv']);
    raise exception 'Uncredentialed publication lookup succeeded';
  exception when insufficient_privilege then null; end;
end; $test$;
reset role;
update radar_internal.news_schedule set claimed_slot='2003-05-01 01:30Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 01:30Z','[{"outletId":"ctv-news","observedAt":"2003-05-01T12:30:00Z",
  "headlines":[{"title":"Original CTV fixture","url":"https://example.com/ctv","publishedAt":null}]}]');
do $test$ begin
  if public.lookup_trends_radar_publications('ctv-news',array['https://example.com/ctv']) <> '{}'::jsonb then
    raise exception 'Unknown publication date should be retried';
  end if;
  begin
    perform public.lookup_trends_radar_publications('ctv-news',array_fill('x'::text,array[101]));
    raise exception 'Oversized publication lookup accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.lookup_trends_radar_publications('test-news',array['https://example.com/ctv']);
    raise exception 'Other outlet lookup accepted';
  exception when invalid_parameter_value then null; end;
end; $test$;
reset role;
update radar_internal.news_schedule set claimed_slot='2003-05-01 01:45Z';
set local role service_role;
select public.finish_trends_radar_news('2003-05-01 01:45Z','[{"outletId":"ctv-news","observedAt":"2003-05-01T12:45:00Z",
  "headlines":[{"title":"Modified fixture","url":"https://example.com/ctv","publishedAt":"2003-05-01T07:12:34.123Z"}]}]');
do $test$ declare
  known jsonb := public.lookup_trends_radar_publications('ctv-news',array['https://example.com/ctv','https://example.com/absent']);
begin
  if known - 'https://example.com/ctv' <> '{}'::jsonb
     or (known->>'https://example.com/ctv')::timestamptz is distinct from timestamptz '2003-05-01 07:12:34.123Z' then
    raise exception 'Incorrect cached publication';
  end if;
end; $test$;
reset role;
do $test$ begin
  if not exists (select 1 from radar_internal.news_headlines where outlet_id='ctv-news' and url='https://example.com/ctv'
    and title='Original CTV fixture' and first_seen_at=timestamptz '2003-05-01 12:30Z'
    and published_at=timestamptz '2003-05-01 07:12:34.123Z') then
    raise exception 'Backfilling publication changed original CTV headline history';
  end if;
end; $test$;
rollback;
