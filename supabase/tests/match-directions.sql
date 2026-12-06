begin;
-- Use an isolated future publication window, leaving concurrent real matches alone.
do $test$
declare
  anchor timestamptz:=date_trunc('day',now())+interval '30 days';
  article_key text:='h:radar-direction-fixture';
  vec extensions.vector(384):=array_fill(0.05::real,array[384])::extensions.vector;
  model text;
  job uuid:=gen_random_uuid();
  item uuid;
begin
  update radar_internal.match_cursor set embedding_model=coalesce(embedding_model,'fixture-model') where singleton
    returning embedding_model into model;
  insert into radar_internal.news_headlines(id,outlet_id,title,summary,url,published_at,first_seen_at)
    values('radar-direction-fixture','fixture-desk','Postal workers walk out','A Canada Post strike began.',
           'https://example.org/walkout',anchor,anchor);
  update radar_internal.match_documents set embedding=vec,dirty_since='-infinity' where id=article_key;
  insert into radar_internal.match_documents(id,source,title,wording,embedding,dirty_since)
    values ('t:fixture-earlier','google','Canada Post strike','canada post strike',vec,null),
           ('t:fixture-outside','google','Old walkout','old walkout',vec,null);
  insert into radar_internal.match_sightings(topic,seen_at,location) values
    ('t:fixture-earlier',anchor-interval '1 hour','CA'),('t:fixture-outside',anchor-interval '3 days','CA');
  perform public.plan_trends_radar_matches(1,model);
  if not exists(select from radar_internal.match_reviews where article=article_key and topic='t:fixture-earlier')
     or exists(select from radar_internal.match_reviews where article=article_key and topic='t:fixture-outside')
  then raise exception 'Headline arrival did not find the earlier in-window trend'; end if;

  -- The same article was already planned when this X topic arrived.
  insert into radar_internal.match_documents(id,source,title,wording,embedding,dirty_since)
    values('t:fixture-later','x','postal strike','postal strike',vec,'-infinity');
  insert into radar_internal.match_sightings(topic,seen_at,location)
    values('t:fixture-later',anchor+interval '3 hours','x-toronto');
  perform public.plan_trends_radar_matches(1,model);
  select id into strict item from radar_internal.match_reviews where topic='t:fixture-later' and article=article_key;
  update radar_internal.match_reviews set review_lease=job,review_model='fixture' where id=item;
  if public.finish_trends_radar_match_reviews(job,'fixture',jsonb_build_array(jsonb_build_object(
    'id',item,'verdict','match','reason','Same strike','articleEvidence','invented quotation','trendEvidence','postal strike')))<>0
  then raise exception 'Accepted unsupported evidence'; end if;
  if public.finish_trends_radar_match_reviews(job,'fixture',jsonb_build_array(jsonb_build_object(
    'id',item,'verdict','match','reason','Same strike','articleEvidence','Canada Post strike','trendEvidence','postal strike')))<>1
  then raise exception 'Failed to persist the verified later trend'; end if;
end $test$;
set local role service_role;
do $test$
declare
  anchor timestamptz:=date_trunc('day',now())+interval '30 days';
  row_json jsonb;
begin
  select h into strict row_json from jsonb_array_elements(
    public.read_trends_radar_news(anchor,anchor+interval '1 day')->'headlines') h where h->>'id'='radar-direction-fixture';
  if row_json#>>'{matchReviews,0,source}' is distinct from 'x' or
     row_json#>>'{matchReviews,0,articleEvidence}' is distinct from 'Canada Post strike' or
     (row_json#>>'{matchReviews,0,seenAt}')::timestamptz is distinct from anchor+interval '3 hours'
  then raise exception 'The news reader did not return the evidence and later sighting'; end if;
end $test$;
rollback;
