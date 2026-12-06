create extension if not exists vector with schema extensions;
create extension if not exists unaccent with schema extensions;
alter table radar_internal.news_headlines add column summary text;

-- One document per article or distinct source + trend wording + supplied context.
-- Repeated observations share an embedding. Google context never describes an X trend.
create table radar_internal.match_documents (
  id text primary key,
  headline_id text unique references radar_internal.news_headlines(id) on delete cascade,
  source text check (source in ('google','x')),
  title text not null,
  context text,
  wording text not null,
  article_at timestamptz,
  expires_at timestamptz not null default 'infinity',
  embedding extensions.vector(384),
  embed_lease uuid,
  embed_until timestamptz,
  dirty_since timestamptz default now(),
  added_at timestamptz not null default now(),
  activity_at timestamptz not null default now(),
  check ((source is null) = (headline_id is not null)),
  check ((article_at is null) = (headline_id is null))
);
create index match_embedding_queue on radar_internal.match_documents(added_at,id) where embedding is null;
create index match_search_queue on radar_internal.match_documents(dirty_since,id) where dirty_since is not null and embedding is not null;
create index match_article_times on radar_internal.match_documents(article_at) where headline_id is not null;
create table radar_internal.match_sightings (
  topic text not null references radar_internal.match_documents(id) on delete cascade,
  seen_at timestamptz not null,
  location text not null,
  primary key(topic,seen_at,location)
);
create index match_sighting_time on radar_internal.match_sightings(seen_at);
create table radar_internal.match_reviews (
  id uuid primary key default gen_random_uuid(),
  article text not null references radar_internal.match_documents(id) on delete cascade,
  topic text not null references radar_internal.match_documents(id) on delete cascade,
  seen_at timestamptz not null,
  location text not null,
  review_lease uuid,
  review_until timestamptz,
  review_model text,
  verdict text check (verdict in ('match','different','unclear')),
  reason text,
  article_evidence text,
  trend_evidence text,
  added_at timestamptz not null default now(),
  unique(article,topic)
);
create index match_review_queue on radar_internal.match_reviews(added_at,id) where verdict is null;
create table radar_internal.match_cursor (
  singleton boolean primary key default true check(singleton),
  seq bigint not null,
  embedding_model text
);
insert into radar_internal.match_cursor(seq) values(0);
alter table radar_internal.match_documents enable row level security;
alter table radar_internal.match_sightings enable row level security;
alter table radar_internal.match_reviews enable row level security;
alter table radar_internal.match_cursor enable row level security;
revoke all on radar_internal.match_documents,radar_internal.match_sightings,radar_internal.match_reviews,radar_internal.match_cursor
  from public,anon,authenticated,service_role;

create function radar_internal.match_words(p_text text) returns text
language sql stable strict set search_path='' as $$
  select trim(regexp_replace(lower(extensions.unaccent(regexp_replace(normalize(p_text,NFKC),
    '([[:lower:]])([[:upper:]])','\1 \2','g'))),'[^[:alnum:]]+',' ','g'))
$$;

-- Preserve the news collector's existing claim, deduplication and expiry rules.
alter function public.finish_trends_radar_news(timestamptz,jsonb) set schema radar_internal;
revoke all on function radar_internal.finish_trends_radar_news(timestamptz,jsonb) from public,anon,authenticated,service_role;
create function public.finish_trends_radar_news(p_slot timestamptz,p_outlets jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform 1 from radar_internal.news_schedule where enabled and claimed_slot=p_slot
    and finished_slot is distinct from p_slot for update;
  if not found then return; end if;
  perform radar_internal.finish_trends_radar_news(p_slot,p_outlets);
  update radar_internal.news_headlines h set summary=left(trim(a->>'summary'),600)
    from jsonb_array_elements(p_outlets) o cross join lateral jsonb_array_elements(
      case when jsonb_typeof(o->'headlines')='array' then o->'headlines' else '[]'::jsonb end) a
    where nullif(o->>'error','') is null and jsonb_typeof(a->'summary')='string'
      and nullif(trim(a->>'summary'),'') is not null and h.summary is null
      and h.id=encode(sha256(convert_to((o->>'outletId')||chr(10)||(a->>'url'),'UTF8')),'hex')
      and h.title=a->>'title';
end $$;

create function radar_internal.match_news_trigger() returns trigger
language plpgsql security definer set search_path='' as $$
declare at_time timestamptz:=coalesce(new.published_at,new.first_seen_at);
begin
  if tg_op='UPDATE' and (new.title,new.summary,new.published_at) is not distinct from
                        (old.title,old.summary,old.published_at) then return new; end if;
  -- An enriched article must not keep a judgment made against older text.
  delete from radar_internal.match_documents where headline_id=new.id;
  if at_time >= now()-interval '7 days' then
    insert into radar_internal.match_documents(id,headline_id,title,context,wording,article_at,activity_at,expires_at)
      values('h:'||new.id,new.id,new.title,new.summary,radar_internal.match_words(concat_ws(' ',new.title,new.summary)),at_time,
        at_time,case when new.outlet_id='abc-news' then least(new.first_seen_at,at_time)+interval '7 days' else 'infinity' end);
  end if;
  return new;
end $$;
create trigger match_news_input after insert or update of title,summary,published_at on radar_internal.news_headlines
  for each row execute function radar_internal.match_news_trigger();
insert into radar_internal.match_documents(id,headline_id,title,context,wording,article_at,activity_at,expires_at)
select 'h:'||id,id,title,summary,radar_internal.match_words(concat_ws(' ',title,summary)),coalesce(published_at,first_seen_at),
  coalesce(published_at,first_seen_at),
  case when outlet_id='abc-news' then least(first_seen_at,coalesce(published_at,first_seen_at))+interval '7 days' else 'infinity' end
from radar_internal.news_headlines where coalesce(published_at,first_seen_at)>=now()-interval '7 days';

-- Read the append-only journal in bounded batches outside the collectors' write transactions.
create function public.sync_trends_radar_match_inputs(p_limit integer default 200) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cursor_seq bigint; high_seq bigint; n integer;
begin
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'Invalid event limit'; end if;
  select seq into strict cursor_seq from radar_internal.match_cursor where singleton for update;
  select max(seq),count(*) into high_seq,n from (
    select seq from public.trends_radar_events where seq>cursor_seq order by seq limit p_limit
  ) batch;
  delete from radar_internal.match_documents where expires_at<=now();
  -- Completed reviews keep their exact timestamp and place. Only the recent search index rolls off.
  delete from radar_internal.match_sightings where seen_at < now()-interval '8 days';
  if n>0 then
    with inputs as materialized (
      select e.payload->>'source' as source, trim(r->>'title') as title,
        case when e.payload->>'source'='google' then nullif(left(trim(r->>'context'),600),'') end as context,
        (e.payload->>'time')::timestamptz as seen_at, e.payload->>'locationId' as location
      from public.trends_radar_events e cross join lateral jsonb_array_elements(
        case when jsonb_typeof(e.payload->'rows')='array' then e.payload->'rows' else '[]'::jsonb end) r
      where e.seq>cursor_seq and e.seq<=high_seq and e.payload->>'type'='feed'
        and e.payload->>'source' in ('google','x') and nullif(e.payload->>'error','') is null
        and jsonb_typeof(r->'title')='string' and length(trim(r->>'title')) between 1 and 2048
        and nullif(e.payload->>'locationId','') is not null and (e.payload->>'time')::timestamptz>=now()-interval '8 days'
    ), keyed as materialized (
      select 't:'||encode(sha256(convert_to(jsonb_build_array(source,title,context)::text,'UTF8')),'hex') as id,i.*
      from inputs i
    ), touched as (
      insert into radar_internal.match_documents as d(id,source,title,context,wording,activity_at)
      select id,source,title,context,radar_internal.match_words(title),max(seen_at) from keyed
        group by id,source,title,context order by id
      on conflict(id) do update set dirty_since=coalesce(d.dirty_since,now()),
        activity_at=greatest(d.activity_at,excluded.activity_at)
      returning id
    )
    insert into radar_internal.match_sightings(topic,seen_at,location)
      select distinct k.id,k.seen_at,k.location from keyed k join touched t using(id)
      on conflict do nothing;
    update radar_internal.match_cursor set seq=high_seq where singleton;
  end if;
  return jsonb_build_object('events',n,'remaining',exists(select from public.trends_radar_events
    where seq>coalesce(high_seq,cursor_seq)));
end $$;

create function public.claim_trends_radar_match_embeddings(p_lease uuid,p_limit integer,p_model text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; model_name text;
begin
  if p_lease is null or p_limit is null or p_limit not between 1 and 256 or
     p_model is null or length(trim(p_model)) not between 1 and 150 then raise exception 'Invalid embedding claim'; end if;
  update radar_internal.match_cursor set embedding_model=coalesce(embedding_model,p_model)
    where singleton and (embedding_model is null or embedding_model=p_model) returning embedding_model into model_name;
  if not found then raise exception 'Embedding model differs from the stored vectors'; end if;
  with ranked as (
    select d.id,row_number() over(partition by (d.headline_id is null) order by
      case when mod(floor(extract(epoch from now())/60)::bigint,4)=0 then d.added_at end,
      d.activity_at desc,d.id) as ord
    from radar_internal.match_documents d where d.embedding is null and d.expires_at>now()
      and (d.embed_until is null or d.embed_until<now())
  ), picked as (
    select d.id from ranked r join radar_internal.match_documents d on d.id=r.id
    order by r.ord,d.id limit p_limit for update of d skip locked
  ), claimed as (
    update radar_internal.match_documents d set embed_lease=p_lease,embed_until=now()+interval '5 minutes'
      from picked p where d.id=p.id returning d.*
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',c.id,'text',concat_ws(chr(10),c.title,c.context),
    'language',case when h.outlet_id in ('radio-canada','la-presse','le-devoir') then 'fr' end))),'[]'::jsonb)
    into result from claimed c left join radar_internal.news_headlines h on h.id=c.headline_id;
  return result;
end $$;

create function public.finish_trends_radar_match_embeddings(p_lease uuid,p_model text,p_items jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  if p_lease is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)>256 or
     not exists(select from radar_internal.match_cursor where embedding_model=p_model) then raise exception 'Invalid embedding completion'; end if;
  with vectors as materialized (
    select x->>'id' id,(x->'embedding')::text::extensions.vector(384) as v from jsonb_array_elements(p_items) x
  )
  update radar_internal.match_documents d set embedding=i.v,embed_lease=null,embed_until=null,
      dirty_since=coalesce(d.dirty_since,now())
    from vectors i where d.id=i.id and d.embed_lease=p_lease and d.embedding is null
      and i.v operator(extensions.<#>) i.v < 0;
  get diagnostics n=row_count; return n;
end $$;

-- Search in both directions. Preserve whole-phrase candidates outside the three nearest
-- neighbours. A journal observation, rather than a term's global first/last date, must
-- fall inside the article's window. A later recurrence can therefore qualify.
create function public.plan_trends_radar_matches(p_limit integer,p_model text)
returns integer language plpgsql security definer set search_path='' as $$
declare doc radar_internal.match_documents%rowtype; n integer:=0;
begin
  if p_limit is null or p_limit not between 1 and 100 or not exists(
     select from radar_internal.match_cursor where embedding_model=p_model) then raise exception 'Invalid search request'; end if;
  for doc in select * from radar_internal.match_documents d
    where d.dirty_since is not null and d.embedding is not null and d.expires_at>now()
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

create function public.claim_trends_radar_match_reviews(p_lease uuid,p_limit integer,p_model text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if p_lease is null or p_limit is null or p_limit not between 1 and 100 or
     p_model is null or length(trim(p_model)) not between 1 and 150 then raise exception 'Invalid review claim'; end if;
  with picked as (
    select r.id from radar_internal.match_reviews r join radar_internal.match_documents a on a.id=r.article
    where a.expires_at>now() and r.verdict is null and (r.review_until is null or r.review_until<now())
    order by r.added_at,r.id limit p_limit for update of r skip locked
  ), claimed as (
    update radar_internal.match_reviews r set review_lease=p_lease,review_until=now()+interval '5 minutes',review_model=p_model
    from picked p where r.id=p.id returning r.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'headline',a.title,'summary',a.context,
        'topicTitle',t.title,'topicContext',t.context,'source',t.source)),'[]'::jsonb) into result
    from claimed c join radar_internal.match_documents a on a.id=c.article join radar_internal.match_documents t on t.id=c.topic;
  return result;
end $$;

create function public.finish_trends_radar_match_reviews(p_lease uuid,p_model text,p_items jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  if p_lease is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)>100
    then raise exception 'Invalid review completion'; end if;
  update radar_internal.match_reviews r set verdict=i->>'verdict',reason=i->>'reason',
    article_evidence=nullif(i->>'articleEvidence',''),trend_evidence=nullif(i->>'trendEvidence',''),
    review_lease=null,review_until=null
    from jsonb_array_elements(p_items) i,radar_internal.match_documents a,radar_internal.match_documents t
    where r.id=(i->>'id')::uuid and r.review_lease=p_lease and r.review_model=p_model and r.verdict is null
      and a.id=r.article and t.id=r.topic and a.expires_at>now()
      and i->>'verdict' in ('match','different','unclear') and length(trim(i->>'reason')) between 1 and 800
      and (nullif(i->>'articleEvidence','') is null or strpos(concat_ws(chr(10),a.title,a.context),i->>'articleEvidence')>0)
      and (nullif(i->>'trendEvidence','') is null or strpos(concat_ws(chr(10),t.title,t.context),i->>'trendEvidence')>0)
      and (i->>'verdict'<>'match' or
         (length(trim(i->>'articleEvidence'))>0 and length(trim(i->>'trendEvidence'))>0));
  get diagnostics n=row_count; return n;
end $$;

-- Keep the existing scoped reader and all publication-date/expiry behaviour.
alter function public.read_trends_radar_news(timestamptz,timestamptz) set schema radar_internal;
revoke all on function radar_internal.read_trends_radar_news(timestamptz,timestamptz) from public,anon,authenticated,service_role;
create function radar_internal.with_match_reviews(item jsonb)
returns jsonb language sql stable strict set search_path='' as $$
  select item||jsonb_build_object('summary',h.summary,'matchReviews',reviews.shown,'matchReviewCounts',reviews.counts)
  from radar_internal.news_headlines h cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('topicTitle',t.title,'source',t.source,'topicContext',t.context,
      'verdict',r.verdict,'reason',r.reason,'articleEvidence',r.article_evidence,'trendEvidence',r.trend_evidence,
      'seenAt',r.seen_at,'locationId',r.location) order by r.seen_at,t.title,t.id)
      filter(where r.verdict='match' or r.rn<=3),'[]'::jsonb) as shown,
      jsonb_build_object('match',count(*) filter(where verdict='match'),'different',count(*) filter(where verdict='different'),
        'unclear',count(*) filter(where verdict='unclear')) as counts
    from (select rev.*,row_number() over(partition by rev.verdict order by rev.added_at desc,rev.id) as rn
      from radar_internal.match_reviews rev where rev.article='h:'||h.id and rev.verdict is not null) r
    join radar_internal.match_documents t on t.id=r.topic
  ) reviews where h.id=item->>'id'
$$;
create function public.read_trends_radar_news(p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare base jsonb; enriched jsonb; outlet_status jsonb;
begin
  base:=radar_internal.read_trends_radar_news(p_from,p_to);
  select coalesce(jsonb_agg(radar_internal.with_match_reviews(item) order by position),'[]'::jsonb)
    into enriched from jsonb_array_elements(base->'headlines') with ordinality as items(item,position);
  select coalesce(jsonb_agg(case when jsonb_typeof(item->'latestHeadline')='object' then
      jsonb_set(item,'{latestHeadline}',radar_internal.with_match_reviews(item->'latestHeadline')) else item end
      order by position),'[]'::jsonb)
    into outlet_status from jsonb_array_elements(base->'status') with ordinality as items(item,position);
  return jsonb_set(jsonb_set(base,'{headlines}',enriched),'{status}',outlet_status);
end $$;

revoke all on function radar_internal.match_words(text),radar_internal.match_news_trigger(),
    radar_internal.with_match_reviews(jsonb) from public,anon,authenticated,service_role;
revoke all on function public.finish_trends_radar_news(timestamptz,jsonb),public.sync_trends_radar_match_inputs(integer),
  public.claim_trends_radar_match_embeddings(uuid,integer,text),public.finish_trends_radar_match_embeddings(uuid,text,jsonb),
  public.plan_trends_radar_matches(integer,text),public.claim_trends_radar_match_reviews(uuid,integer,text),
  public.finish_trends_radar_match_reviews(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.finish_trends_radar_news(timestamptz,jsonb),public.sync_trends_radar_match_inputs(integer),
  public.claim_trends_radar_match_embeddings(uuid,integer,text),public.finish_trends_radar_match_embeddings(uuid,text,jsonb),
  public.plan_trends_radar_matches(integer,text),public.claim_trends_radar_match_reviews(uuid,integer,text),
  public.finish_trends_radar_match_reviews(uuid,text,jsonb) to service_role;
revoke all on function public.read_trends_radar_news(timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.read_trends_radar_news(timestamptz,timestamptz) to anon,service_role;
