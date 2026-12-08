-- Admin-only date focus for a bounded manual matching run. The existing
-- worker reads it when searching for candidates and claiming their reviews.
create table radar_internal.match_manual_window (
  singleton boolean primary key default true check (singleton),
  from_at timestamptz not null check (isfinite(from_at)),
  to_at timestamptz not null check (isfinite(to_at)),
  expires_at timestamptz not null check (isfinite(expires_at)),
  check (to_at > from_at and to_at - from_at <= interval '25 hours')
);
alter table radar_internal.match_manual_window enable row level security;
revoke all on radar_internal.match_manual_window from public,anon,authenticated,service_role;

create or replace function public.plan_trends_radar_matches(p_limit integer,p_model text)
returns integer language plpgsql security definer set search_path='' as $$
declare
  doc radar_internal.match_documents%rowtype;
  n integer:=0;
  focus_from timestamptz;
  focus_to timestamptz;
begin
  if p_limit is null or p_limit not between 1 and 100 or not exists(
     select from radar_internal.match_cursor where embedding_model=p_model) then raise exception 'Invalid search request'; end if;
  select from_at,to_at into focus_from,focus_to
    from radar_internal.match_manual_window where singleton and expires_at > now();
  for doc in select * from radar_internal.match_documents d
    where d.dirty_since is not null and d.embedding is not null and d.expires_at>now()
    and (focus_from is null or (d.headline_id is not null and d.article_at >= focus_from and d.article_at < focus_to))
    order by d.dirty_since,d.id limit p_limit for update skip locked loop
    with eligible as materialized (
      select doc.id as article,t.id as topic,t.wording as candidate,t.source as platform,
        t.wording as trend_words,doc.wording as article_words,f.seen_at,f.location,
        t.embedding operator(extensions.<=>) doc.embedding as distance
      from radar_internal.match_documents t
      cross join lateral (select s.seen_at,s.location from radar_internal.match_sightings s where s.topic=t.id
        and s.seen_at between doc.article_at-interval '24 hours' and doc.article_at+interval '24 hours'
        order by s.seen_at,s.location limit 1) f
      where doc.headline_id is not null and t.source is not null and t.embedding is not null
      union all
      select a.id,doc.id,a.id,doc.source,doc.wording,a.wording,f.seen_at,f.location,
        a.embedding operator(extensions.<=>) doc.embedding
      from radar_internal.match_documents a
      cross join lateral (select s.seen_at,s.location from radar_internal.match_sightings s where s.topic=doc.id
        and s.seen_at between a.article_at-interval '24 hours' and a.article_at+interval '24 hours'
        order by s.seen_at,s.location limit 1) f
      where doc.source is not null and a.headline_id is not null and a.embedding is not null and a.expires_at>now()
        and a.article_at >= now()-interval '9 days'
    ), nearest as (
      select candidate from eligible group by candidate order by min(distance),candidate limit 3
    ), choices as (
      select e.*,row_number() over(partition by e.candidate,e.platform order by e.distance,e.topic) as variant
      from eligible e where e.candidate in (select candidate from nearest)
        or (length(e.trend_words)>=3 and strpos(' '||e.article_words||' ',' '||e.trend_words||' ')>0)
    )
    insert into radar_internal.match_reviews as r(article,topic,seen_at,location)
      select c.article,c.topic,c.seen_at,c.location from choices c where c.variant=1 order by c.article,c.topic
      on conflict(article,topic) do update set seen_at=excluded.seen_at,location=excluded.location
        where (excluded.seen_at,excluded.location)<(r.seen_at,r.location);
    update radar_internal.match_documents set dirty_since=null where id=doc.id;
    n:=n+1;
  end loop;
  return n;
end $$;

create or replace function public.claim_trends_radar_match_reviews(p_lease uuid,p_limit integer,p_model text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  picked_ids uuid[];
  focus_from timestamptz;
  focus_to timestamptz;
begin
  if p_lease is null or p_limit is null or p_limit not between 1 and 100 or
     p_model is null or length(trim(p_model)) not between 1 and 150 then raise exception 'Invalid review claim'; end if;
  select from_at,to_at into focus_from,focus_to
    from radar_internal.match_manual_window where singleton and expires_at > now();
  if focus_from is not null then
    with focused as materialized (
      -- Put one candidate from each headline ahead of repeats.
      select r.id,row_number() over(partition by r.article order by r.strength desc nulls last,r.added_at,r.id) as position,
        exists(select from radar_internal.match_reviews prior where prior.article=r.article and prior.verdict is not null) as reviewed
      from radar_internal.match_documents a join radar_internal.match_reviews r on r.article=a.id
      where a.article_at >= focus_from and a.article_at < focus_to
        and a.expires_at>now() and r.verdict is null and (r.review_until is null or r.review_until<now())
    )
    select array(
      select r.id from focused f join radar_internal.match_reviews r on r.id=f.id
      where r.verdict is null and (r.review_until is null or r.review_until<now())
      order by f.position,f.reviewed,r.strength desc nulls last,r.added_at,r.id
      limit p_limit for update of r skip locked
    ) into picked_ids;
  else
    with oldest as materialized (
      select r.id from radar_internal.match_reviews r join radar_internal.match_documents a on a.id=r.article
      where a.expires_at>now() and r.verdict is null and (r.review_until is null or r.review_until<now())
      order by r.added_at,r.id limit (p_limit/4) for update of r skip locked
    ), strongest as materialized (
      select r.id from radar_internal.match_reviews r join radar_internal.match_documents a on a.id=r.article
      where a.expires_at>now() and r.verdict is null and (r.review_until is null or r.review_until<now())
        and not exists(select from oldest o where o.id=r.id)
      order by r.strength desc nulls last,r.added_at,r.id
      limit (p_limit-(select count(*) from oldest)) for update of r skip locked
    )
    select array(select id from oldest union all select id from strongest) into picked_ids;
  end if;
  with claimed as (
    update radar_internal.match_reviews r set review_lease=p_lease,review_until=now()+interval '5 minutes',review_model=p_model
      where r.id=any(picked_ids) returning r.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'headline',a.title,'summary',a.context,
        'topicTitle',t.title,'topicContext',t.context,'source',t.source)),'[]'::jsonb) into result
    from claimed c join radar_internal.match_documents a on a.id=c.article join radar_internal.match_documents t on t.id=c.topic;
  return result;
end $$;

