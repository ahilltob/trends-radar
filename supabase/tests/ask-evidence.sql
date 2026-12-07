begin;
set local time zone 'UTC';
select set_config('radar.test_ask_reader',
  replace(gen_random_uuid()::text,'-','')||'testfixture',true) is not null;
insert into radar_internal.reader_keys values(sha256(convert_to(current_setting('radar.test_ask_reader'),'UTF8')));

insert into radar_internal.news_headlines(id,outlet_id,title,url,published_at,first_seen_at,summary)
  values('ask-evidence-fixture','ctv-news','The lead singer announces a tour','https://www.ctvnews.ca/music',
    '2003-12-01 12:30Z','2003-12-01 13:15Z','Five cities have been announced.');
insert into radar_internal.match_documents(id,headline_id,title,wording,article_at)
  values('h:ask-evidence-fixture','ask-evidence-fixture','The lead singer announces a tour','the lead singer announces a tour','2003-12-01 12:30Z');
insert into radar_internal.match_documents(id,source,title,wording) values('t:ask-bono','google','Bono','bono');
insert into radar_internal.match_reviews(article,topic,seen_at,location,verdict)
  values('h:ask-evidence-fixture','t:ask-bono','2003-12-01 13:30Z','CA-ON','match');
do $test$
begin
  if exists(select from radar_internal.news_headlines where id='ask-evidence-fixture'
    and (title_known_at is null or publication_known_at is null or summary_known_at is null)) or
    exists(select from radar_internal.match_reviews where topic='t:ask-bono' and verdict_known_at is null)
    then raise exception 'Missing evidence availability timestamp'; end if;
end $test$;
-- Simulate the original discovery, then three later additions, in one transaction.
update radar_internal.news_headlines set title_known_at='2003-12-01 13:15Z',
  publication_known_at='2003-12-01 14:00Z',summary_known_at='2003-12-01 14:05Z' where id='ask-evidence-fixture';
update radar_internal.match_reviews set verdict_known_at='2003-12-01 13:50Z' where topic='t:ask-bono';
set local role anon;
do $test$
declare row_item jsonb;
begin
  perform set_config('request.headers','{}',true);
  begin
    perform public.read_trends_radar_ask_news('2003-12-01 12:00Z','2003-12-01 14:10Z');
    raise exception 'Ask news reader missing credential check';
  exception when insufficient_privilege then null; end;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',current_setting('radar.test_ask_reader'))::text,true);
  row_item:=public.read_trends_radar_ask_news('2003-12-01 13:00Z','2003-12-01 13:45Z')->'headlines'->0;
  if row_item->>'id' is distinct from 'ask-evidence-fixture' or row_item->>'publishedAt' is not null
      or row_item->>'summary' is not null or row_item->'matchReviews' is distinct from '[]'::jsonb
    then raise exception 'Replay included later evidence or lost an originally undated story'; end if;
  row_item:=public.read_trends_radar_ask_news('2003-12-01 12:00Z','2003-12-01 14:10Z')->'headlines'->0;
  if row_item->'matchReviews'->0->>'topicTitle' is distinct from 'Bono' or
    row_item->>'summary' is distinct from 'Five cities have been announced.' or
    (row_item->>'publishedAt')::timestamptz is distinct from timestamptz '2003-12-01 12:30Z'
    then raise exception 'Replay omitted evidence already available'; end if;
end $test$;
rollback;
