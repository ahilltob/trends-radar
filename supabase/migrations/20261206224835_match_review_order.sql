-- Review strong candidates promptly while always advancing older comparisons.
alter table radar_internal.match_reviews add column strength real;
create function radar_internal.match_candidate_strength(p_article text,p_topic text)
returns real language sql stable set search_path='' as $$
  select (case when length(t.wording)>=4 and strpos(' '||a.wording||' ',' '||t.wording||' ')>0
               then 1.0 else 0.0 end + 1.0 - (a.embedding operator(extensions.<=>) t.embedding))::real
  from radar_internal.match_documents a,radar_internal.match_documents t
  where a.id=p_article and t.id=p_topic
$$;
create function radar_internal.set_match_candidate_strength() returns trigger
language plpgsql set search_path='' as $$
begin
  new.strength:=radar_internal.match_candidate_strength(new.article,new.topic);
  return new;
end $$;
create trigger prioritise_topic_review before insert on radar_internal.match_reviews
  for each row execute function radar_internal.set_match_candidate_strength();
update radar_internal.match_reviews set strength=radar_internal.match_candidate_strength(article,topic)
  where verdict is null;
create index match_review_strength on radar_internal.match_reviews(strength desc nulls last,added_at,id) where verdict is null;
revoke all on function radar_internal.match_candidate_strength(text,text),radar_internal.set_match_candidate_strength()
  from public,anon,authenticated,service_role;

create or replace function public.claim_trends_radar_match_reviews(p_lease uuid,p_limit integer,p_model text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if p_lease is null or p_limit is null or p_limit not between 1 and 100 or
     p_model is null or length(trim(p_model)) not between 1 and 150 then raise exception 'Invalid review claim'; end if;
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
  ), picked as (select id from oldest union all select id from strongest), claimed as (
    update radar_internal.match_reviews r set review_lease=p_lease,review_until=now()+interval '5 minutes',review_model=p_model
      from picked p where r.id=p.id returning r.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'headline',a.title,'summary',a.context,
        'topicTitle',t.title,'topicContext',t.context,'source',t.source)),'[]'::jsonb) into result
    from claimed c join radar_internal.match_documents a on a.id=c.article join radar_internal.match_documents t on t.id=c.topic;
  return result;
end $$;
