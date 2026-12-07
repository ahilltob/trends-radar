-- A replay can use evidence only once that version of it was available.
alter table radar_internal.news_headlines
  add column title_known_at timestamptz,
  add column summary_known_at timestamptz,
  add column publication_known_at timestamptz;
alter table radar_internal.match_reviews add column verdict_known_at timestamptz;

-- Original titles and non-CTV publication dates came from the initial feed row.
-- Older summaries, CTV date lookups and model decisions have no completion log.
update radar_internal.news_headlines set title_known_at=first_seen_at,
  summary_known_at=case when summary is not null then statement_timestamp() end,
  publication_known_at=case when published_at is null then null
    when outlet_id='ctv-news' then statement_timestamp() else first_seen_at end;
update radar_internal.match_reviews set verdict_known_at=statement_timestamp() where verdict is not null;

create function radar_internal.stamp_ask_headline() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' or new.title is distinct from old.title then
    new.title_known_at:=statement_timestamp();
  end if;
  if tg_op='INSERT' or new.summary is distinct from old.summary then
    new.summary_known_at:=case when new.summary is not null then statement_timestamp() end;
  end if;
  if tg_op='INSERT' or new.published_at is distinct from old.published_at then
    new.publication_known_at:=case when new.published_at is not null then statement_timestamp() end;
  end if;
  return new;
end $$;
create trigger stamp_ask_headline before insert or update of title,summary,published_at
  on radar_internal.news_headlines for each row execute function radar_internal.stamp_ask_headline();

create function radar_internal.stamp_ask_verdict() returns trigger
language plpgsql set search_path='' as $$
begin
  new.verdict_known_at:=case when new.verdict is not null then statement_timestamp() end;
  return new;
end $$;
create trigger stamp_ask_verdict before insert or update of verdict,reason,article_evidence,trend_evidence,seen_at,location
  on radar_internal.match_reviews for each row execute function radar_internal.stamp_ask_verdict();
revoke all on function radar_internal.stamp_ask_headline(),radar_internal.stamp_ask_verdict()
  from public,anon,authenticated,service_role;

-- Use the publication date only if it was already known at the requested
-- time. A CTV lookup completed later must not move an article out of a replay.
create function public.read_trends_radar_ask_news(p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  token text:=nullif(current_setting('request.headers',true),'')::jsonb->>'x-radar-read-token';
  result jsonb;
begin
  if current_setting('role',true) is distinct from 'service_role' and
      (token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists(
        select from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
      )) then raise exception using errcode='42501',message='News reader authorization required'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
      or p_to<=p_from or p_to-p_from>interval '7 days' then
    raise exception using errcode='22023',message='Invalid news time range'; end if;
  with windowed as materialized (
    select h.*,known.pub,coalesce(known.pub,h.first_seen_at) as shown
    from radar_internal.news_headlines h cross join lateral (
      select case when h.publication_known_at<p_to then h.published_at end as pub
    ) known
    where h.first_seen_at<p_to and h.title_known_at<p_to
      and coalesce(known.pub,h.first_seen_at)>=p_from and coalesce(known.pub,h.first_seen_at)<p_to
      and (h.outlet_id<>'abc-news' or least(h.first_seen_at,coalesce(h.published_at,h.first_seen_at))>now()-interval '7 days')
    order by shown desc,h.id limit 2001
  ), articles as (
    select jsonb_build_object('id',h.id,'outletId',h.outlet_id,'url',h.url,'title',h.title,
      'publishedAt',h.pub,'firstSeenAt',h.first_seen_at,'titleKnownAt',h.title_known_at,
      'publicationKnownAt',case when h.pub is not null then h.publication_known_at end,
      'summary',case when h.summary_known_at<p_to then h.summary end,
      'summaryKnownAt',case when h.summary_known_at<p_to then h.summary_known_at end,
      'matchReviews',matches.items) as item,h.shown,h.id
    from windowed h cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object('topicTitle',t.title,'source',t.source,'verdict',r.verdict,
        'seenAt',r.seen_at,'verdictKnownAt',r.verdict_known_at) order by r.seen_at,t.title,t.id),'[]'::jsonb) as items
      from radar_internal.match_reviews r join radar_internal.match_documents t on t.id=r.topic
      where r.article='h:'||h.id and r.verdict='match' and r.verdict_known_at<p_to and r.seen_at<p_to
    ) matches order by h.shown desc,h.id limit 2000
  )
  select jsonb_build_object('headlines',coalesce(jsonb_agg(item order by shown desc,id),'[]'::jsonb),
    'truncated',(select count(*)>2000 from windowed)) into result from articles;
  return result;
end $$;
revoke all on function public.read_trends_radar_ask_news(timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.read_trends_radar_ask_news(timestamptz,timestamptz) to anon,service_role;
