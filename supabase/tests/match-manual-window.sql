begin;
do $test$
declare
  anchor timestamptz:=date_trunc('day',now())+interval '45 days';
  vector extensions.vector(384):=array_fill(0.05::real,array[384])::extensions.vector;
  model text;
  lease uuid:=gen_random_uuid();
  claimed jsonb;
  planned integer;
begin
  update radar_internal.match_cursor set embedding_model=coalesce(embedding_model,'fixture-model') where singleton
    returning embedding_model into model;
  insert into radar_internal.news_headlines(id,outlet_id,title,summary,url,published_at,first_seen_at) values
    ('manual-window-old','fixture-desk','Older port strike',null,'https://example.org/old',anchor-interval '1 hour',anchor),
    ('manual-window-first','fixture-desk','First rail strike headline',null,'https://example.org/a',anchor,anchor),
    ('manual-window-second','fixture-desk','Second rail strike headline',null,'https://example.org/b',anchor+interval '1 hour',anchor),
    ('manual-window-outside','fixture-desk','Next day rail strike headline',null,'https://example.org/next',anchor+interval '1 day',anchor);
  update radar_internal.match_documents set embedding=vector,dirty_since=case
    when id='h:manual-window-old' then '-infinity'::timestamptz else anchor end
    where headline_id like 'manual-window-%';
  insert into radar_internal.match_documents(id,source,title,wording,embedding,dirty_since) values
    ('t:manual-window-google','google','rail strike','rail strike',vector,'-infinity'),
    ('t:manual-window-x','x','rail strike news','rail strike news',vector,'-infinity'),
    ('t:manual-window-stale','x','port strike','port strike',vector,null);
  insert into radar_internal.match_sightings(topic,seen_at,location) values
    ('t:manual-window-google',anchor-interval '1 hour','CA'),
    ('t:manual-window-x',anchor+interval '1 hour','x-toronto'),
    ('t:manual-window-stale',anchor-interval '2 days','x-toronto');
  insert into radar_internal.match_reviews(article,topic,seen_at,location)
    values('h:manual-window-old','t:manual-window-google',anchor-interval '1 hour','CA');

  insert into radar_internal.match_manual_window(from_at,to_at,expires_at)
    values(anchor,anchor+interval '1 day',now()+interval '20 minutes');
  if public.plan_trends_radar_matches(64,model)<>2 then
    raise exception 'Focused candidate search did not process exactly the two in-window headlines';
  end if;
  if exists(select from radar_internal.match_documents where id in
    ('h:manual-window-old','h:manual-window-outside','t:manual-window-google','t:manual-window-x') and dirty_since is null)
    or exists(select from radar_internal.match_reviews where article like 'h:manual-window-%' and topic='t:manual-window-stale') then
    raise exception 'Focused candidate search changed unrelated rows or matched an out-of-window sighting';
  end if;
  update radar_internal.match_reviews set strength=case article
    when 'h:manual-window-old' then 10 when 'h:manual-window-first' then 9 else 1 end
    where article like 'h:manual-window-%';
  claimed:=public.claim_trends_radar_match_reviews(lease,2,'manual-fixture');
  if jsonb_array_length(claimed)<>2
    or (select count(distinct item->>'headline') from jsonb_array_elements(claimed) item)<>2
    or exists(select from jsonb_array_elements(claimed) item where item->>'headline'='Older port strike') then
    raise exception 'Focused reviews did not prioritize distinct in-window headlines';
  end if;
  if public.finish_trends_radar_match_reviews(lease,'manual-fixture',jsonb_build_array(jsonb_build_object(
    'id',claimed->0->>'id','verdict','match','reason','Same story',
    'articleEvidence','invented','trendEvidence','rail strike')))<>0 then
    raise exception 'Focused review accepted unsupported evidence';
  end if;

  update radar_internal.match_manual_window set expires_at=now()-interval '1 minute';
  claimed:=public.claim_trends_radar_match_reviews(gen_random_uuid(),1,'manual-fixture');
  if claimed->0->>'headline' is distinct from 'Older port strike' then
    raise exception 'Expired focus did not restore the regular review queue';
  end if;
  planned:=public.plan_trends_radar_matches(64,model);
  if planned<>4
    or exists(select from radar_internal.match_documents where id in
      ('h:manual-window-old','h:manual-window-outside','t:manual-window-google','t:manual-window-x') and dirty_since is not null) then
    raise exception 'Expired focus did not restore the regular candidate queue';
  end if;

  insert into radar_internal.news_headlines(id,outlet_id,title,url,published_at,first_seen_at)
    select 'manual-batch-'||n,'fixture-desk','Rail strike update '||n,
           'https://example.org/batch/'||n,anchor,anchor from generate_series(1,3) n;
  update radar_internal.match_documents set embedding=vector where headline_id like 'manual-batch-%';
  update radar_internal.match_manual_window set expires_at=now()+interval '20 minutes';
  if public.plan_trends_radar_matches(64,model)<>2 then
    raise exception 'Focused candidate search did not cap the expensive batch';
  end if;
  if public.plan_trends_radar_matches(64,model)<>1 then
    raise exception 'Focused candidate search did not resume the remaining work';
  end if;
end $test$;
set local role anon;
do $test$
begin
  begin
    perform 1 from radar_internal.match_manual_window;
    raise exception 'Anonymous manual window access is open';
  exception when insufficient_privilege then null;
  end;
end $test$;
rollback;
