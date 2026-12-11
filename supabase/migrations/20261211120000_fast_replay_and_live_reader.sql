-- Compact normalized projections for topic replay and incremental live updates.
-- Replay queries avoid scanning and de-TOASTing raw journal JSONB payloads.

create table radar_internal.live_feeds (
  feed_id integer generated always as identity primary key,
  source text collate "C" not null,
  location text collate "C" not null,
  unique (source, location)
);

create function radar_internal.title_fold(raw text) returns text
language sql immutable set search_path = '' as $$
  select pg_catalog.lower(
    pg_catalog.regexp_replace(
      pg_catalog.translate(
        pg_catalog.regexp_replace(normalize(pg_catalog.btrim(raw), NFKC), '^#', ''),
        pg_catalog.chr(8217) || pg_catalog.chr(8216), ''''''
      ),
      '[[:space:]_]+', '', 'g'
    )
  )
$$;

create table radar_internal.live_titles (
  title_id integer generated always as identity primary key,
  title_hash bytea not null unique,
  title text not null,
  title_fold text not null
);
create index live_titles_fold_idx on radar_internal.live_titles (title_fold);

create table radar_internal.feed_polls (
  seq bigint primary key,
  feed_id integer not null references radar_internal.live_feeds(feed_id),
  total integer,
  observed text collate "C" not null
);
create index feed_polls_feed_time_idx on radar_internal.feed_polls (feed_id, observed, seq);

create table radar_internal.topic_ranks (
  seq bigint not null,
  title_id integer not null,
  rank integer not null,
  primary key (title_id, seq)
);

create table radar_internal.x_titles (
  title text collate "C" primary key,
  last_seq bigint not null,
  last_pos integer not null
);
create index x_titles_order_idx on radar_internal.x_titles (last_seq desc, last_pos desc);

create index live_sighting_revisions_superseded_idx
  on radar_internal.live_sighting_revisions (superseded_at);

alter table radar_internal.live_feeds enable row level security;
alter table radar_internal.live_titles enable row level security;
alter table radar_internal.feed_polls enable row level security;
alter table radar_internal.topic_ranks enable row level security;
alter table radar_internal.x_titles enable row level security;

revoke all on radar_internal.live_feeds, radar_internal.live_titles,
  radar_internal.feed_polls, radar_internal.topic_ranks, radar_internal.x_titles
  from public, anon, authenticated, service_role;
revoke all on function radar_internal.title_fold(text)
  from public, anon, authenticated, service_role;

create function radar_internal.project_replay_events(first_seq bigint, last_seq bigint)
returns void language plpgsql set search_path = '' as $$
begin
  insert into radar_internal.live_feeds (source, location)
    select distinct (e.payload->>'source') collate "C", (e.payload->>'locationId') collate "C"
    from public.trends_radar_events e
    where e.seq between first_seq and last_seq
      and e.payload->>'type' = 'feed'
      and e.payload->>'source' in ('google','x')
      and e.payload->>'locationId' is not null
      and e.payload->>'time' is not null
  on conflict (source, location) do nothing;

  insert into radar_internal.feed_polls (seq, feed_id, total, observed)
    select e.seq, f.feed_id,
      case when coalesce(e.payload->>'error','') = '' and jsonb_typeof(e.payload->'rows') = 'array'
        then jsonb_array_length(e.payload->'rows') end,
      (e.payload->>'time') collate "C"
    from public.trends_radar_events e
    join radar_internal.live_feeds f
      on f.source = (e.payload->>'source') collate "C"
     and f.location = (e.payload->>'locationId') collate "C"
    where e.seq between first_seq and last_seq
      and e.payload->>'type' = 'feed'
      and e.payload->>'source' in ('google','x')
      and e.payload->>'locationId' is not null
      and e.payload->>'time' is not null
  on conflict (seq) do nothing;

  insert into radar_internal.live_titles (title_hash, title, title_fold)
    select distinct on (title_hash) title_hash, title, radar_internal.title_fold(title)
    from (
      select e.seq, r.n::integer as pos, btrim(r.value->>'title') as title,
        sha256(convert_to(btrim(r.value->>'title'), 'UTF8')) as title_hash
      from public.trends_radar_events e
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(e.payload->'rows') = 'array' then e.payload->'rows' else '[]'::jsonb end
      ) with ordinality r(value, n)
      where e.seq between first_seq and last_seq
        and e.payload->>'type' = 'feed'
        and e.payload->>'source' in ('google','x')
        and e.payload->>'locationId' is not null
        and e.payload->>'time' is not null
        and coalesce(e.payload->>'error','') = ''
        and jsonb_typeof(r.value->'title') = 'string'
        and btrim(r.value->>'title') <> ''
    ) titles
    order by title_hash, seq, pos
  on conflict (title_hash) do nothing;

  with ranked as (
    select e.seq, sha256(convert_to(btrim(r.value->>'title'), 'UTF8')) as title_hash,
      min(r.n::integer) as rank
    from public.trends_radar_events e
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e.payload->'rows') = 'array' then e.payload->'rows' else '[]'::jsonb end
    ) with ordinality r(value, n)
    where e.seq between first_seq and last_seq
      and e.payload->>'type' = 'feed'
      and e.payload->>'source' in ('google','x')
      and e.payload->>'locationId' is not null
      and e.payload->>'time' is not null
      and coalesce(e.payload->>'error','') = ''
      and jsonb_typeof(r.value->'title') = 'string'
      and btrim(r.value->>'title') <> ''
    group by e.seq, sha256(convert_to(btrim(r.value->>'title'), 'UTF8'))
  )
  insert into radar_internal.topic_ranks as tr (seq, title_id, rank)
    select r.seq, t.title_id, r.rank
    from ranked r
    join radar_internal.live_titles t on t.title_hash = r.title_hash
  on conflict (title_id, seq) do update
    set rank = least(tr.rank, excluded.rank)
    where excluded.rank < tr.rank;

  with x_rows as (
    select (r.value->>'title') collate "C" as title, e.seq, r.n::integer as pos
    from public.trends_radar_events e
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e.payload->'rows') = 'array' then e.payload->'rows' else '[]'::jsonb end
    ) with ordinality r(value, n)
    where e.seq between first_seq and last_seq
      and e.payload->>'type' = 'feed'
      and e.payload->>'source' = 'x'
      and coalesce(e.payload->>'error','') = ''
      and jsonb_typeof(r.value->'title') = 'string'
      and btrim(r.value->>'title') <> ''
  ), latest_x as (
    select distinct on (title) title, seq, pos
    from x_rows
    order by title, seq desc, pos desc
  )
  insert into radar_internal.x_titles as xt (title, last_seq, last_pos)
    select title, seq, pos from latest_x
  on conflict (title) do update
    set last_seq = excluded.last_seq, last_pos = excluded.last_pos
    where (excluded.last_seq, excluded.last_pos) > (xt.last_seq, xt.last_pos);
end;
$$;
revoke all on function radar_internal.project_replay_events(bigint,bigint)
  from public, anon, authenticated, service_role;

create or replace function radar_internal.project_live_events(first_seq bigint, last_seq bigint)
returns void language plpgsql set search_path = '' as $$
begin
  with events as materialized (
    select seq, payload as p from public.trends_radar_events where seq between first_seq and last_seq
  ), candidates as (
    select lane.kind, e.p->>'source' as source, e.p->>'locationId' as location,
           (e.p->>'time') collate "C" as sort_time, e.seq
    from events e cross join (values ('attempt'),('success')) lane(kind)
    where e.p->>'type' = 'feed' and e.p->>'source' in ('google','x')
      and e.p->>'locationId' is not null and e.p->>'time' is not null
      and (lane.kind = 'attempt' or coalesce(e.p->>'error','') = '')
    union all
    select lane.kind, e.p->>'source', '', '', e.seq
    from events e cross join (values ('cycle'),('completed')) lane(kind)
    where e.p->>'type' = 'cycle' and e.p->>'source' in ('google','x')
      and (lane.kind = 'cycle' or coalesce(e.p->>'completedAt','') <> '')
    union all
    select 'directory', '', '', '', e.seq from events e where e.p->>'type' = 'directory'
    union all
    select 'member', '', member->>'id', '', e.seq from events e
    cross join lateral jsonb_array_elements(case when jsonb_typeof(e.p->'locations')='array'
      then e.p->'locations' else '[]'::jsonb end) member
    where e.p->>'type' = 'directory' and member->>'id' is not null
  )
  insert into radar_internal.live_heads as h (kind,source,location,sort_time,seq)
    select distinct on (kind,source,location) kind,source,location,sort_time,seq from candidates
    order by kind,source,location,sort_time desc,seq desc
  on conflict (kind,source,location) do update set sort_time=excluded.sort_time, seq=excluded.seq
    where (excluded.sort_time,excluded.seq) > (h.sort_time,h.seq);

  with rows as (
    select e.payload->>'source' as source, e.payload->>'locationId' as location,
           btrim(r.value->>'title') as title, (e.payload->>'time') collate "C" as observed,
           e.seq, r.n::integer as pos, r.value as details
    from public.trends_radar_events e cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e.payload->'rows') = 'array' then e.payload->'rows' else '[]'::jsonb end
    ) with ordinality r(value,n)
    where e.seq between first_seq and last_seq and e.payload->>'type' = 'feed'
      and e.payload->>'source' in ('google','x') and e.payload->>'locationId' is not null
      and e.payload->>'time' is not null and coalesce(e.payload->>'error','') = ''
      and jsonb_typeof(r.value->'title') = 'string' and btrim(r.value->>'title') <> ''
  ), ordered as (
    select *, first_value(row(seq,pos)::radar_internal.live_journal_order)
      over (partition by source,location,title collate "C" order by seq,pos) as discovered
    from rows
  ), earliest as (
    select distinct on (source,location,title collate "C") *
    from ordered order by source,location,title collate "C",observed,seq,pos
  )
  insert into radar_internal.live_sightings as s (source,location,title_hash,title,earliest,discovered)
    select source, location, sha256(convert_to(title,'UTF8')), title,
      row(observed,seq,pos,jsonb_strip_nulls(jsonb_build_object('url',details->'url',
        'searchVolume',details->'searchVolume','tweetCount',details->'tweetCount')))::radar_internal.live_observation,
      discovered from earliest
  on conflict (source,location,title_hash) do update
    set earliest=least(s.earliest,excluded.earliest), discovered=least(s.discovered,excluded.discovered)
    where excluded.earliest < s.earliest or excluded.discovered < s.discovered;

  perform radar_internal.project_replay_events(first_seq, last_seq);
end;
$$;
revoke all on function radar_internal.project_live_events(bigint,bigint)
  from public, anon, authenticated, service_role;

-- Backfill normalized replay tables and x_titles in bounded batches.
do $$
declare previous_seq bigint := 0; last_seq bigint;
begin
  loop
    select max(p.seq) into last_seq from (
      select seq from public.trends_radar_events where seq > previous_seq order by seq limit 1500
    ) p;
    exit when last_seq is null;
    perform radar_internal.project_replay_events(previous_seq + 1, last_seq);
    previous_seq := last_seq;
  end loop;
end;
$$;

-- The replay reader no longer scans trends_radar_events directly.
drop index if exists public.trends_radar_events_replay_feed_time;

create function public.read_trends_radar_replay_titles(p_fold text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-radar-read-token';
  titles jsonb;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
  ) then
    raise exception using errcode='42501', message='Journal reader authorization required';
  end if;
  if p_fold is null or p_fold = '' or length(p_fold) > 1024 then
    raise exception using errcode='22023', message='Invalid replay title lookup';
  end if;
  select coalesce(jsonb_agg(t.title order by t.title_id), '[]'::jsonb) into titles
  from radar_internal.live_titles t
  where t.title_fold = p_fold;
  return titles;
end;
$$;
revoke all on function public.read_trends_radar_replay_titles(text)
  from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_replay_titles(text) to anon;

create or replace function public.read_trends_radar_replay_page(
  p_titles text[], p_google_locations text[], p_revision bigint default null,
  p_after_source text default null, p_after_location text default null,
  p_after_time text default null, p_after_seq bigint default null, p_limit integer default 12000
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-radar-read-token';
  current_revision bigint;
  revision bigint;
  v_title_ids integer[];
  v_remaining integer;
  v_feeds jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_last_source text;
  v_last_location text;
  v_last_observed text;
  v_last_seq bigint;
  rec record;
  v_batch jsonb;
  v_count integer;
  v_feed_last_obs text;
  v_feed_last_seq bigint;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
  ) then
    raise exception using errcode='42501', message='Journal reader authorization required';
  end if;
  select coalesce(max(e.seq),0) into current_revision from public.trends_radar_events e;
  revision := coalesce(p_revision, current_revision);
  if revision < 0 or revision > current_revision
      or num_nonnulls(p_after_source,p_after_location,p_after_time,p_after_seq) not in (0,4)
      or (p_after_seq is not null and (p_revision is null or p_after_seq <= 0 or p_after_seq > revision))
      or p_limit is null or p_limit not between 1 and 12000
      or p_titles is null or cardinality(p_titles) > 1024
      or p_google_locations is null or cardinality(p_google_locations) > 1024 then
    raise exception using errcode='22023', message='Invalid replay page parameters';
  end if;

  select array_agg(t.title_id) into v_title_ids
  from radar_internal.live_titles t
  where t.title_hash = any(
    select sha256(convert_to(a.title, 'UTF8')) from unnest(p_titles) a(title)
  ) and t.title collate "C" = any(p_titles);

  if v_title_ids is null or cardinality(v_title_ids) = 0 then
    return jsonb_build_object('revision', revision, 'feeds', '[]'::jsonb, 'next', null);
  end if;

  v_remaining := p_limit;

  for rec in
    with topic_hits as (
      select p.feed_id, f.source, f.location, p.observed, p.seq
      from radar_internal.topic_ranks r
      join radar_internal.feed_polls p on p.seq = r.seq
      join radar_internal.live_feeds f on f.feed_id = p.feed_id
      where r.title_id = any(v_title_ids)
        and r.seq <= revision
        and (f.source = 'x' or f.location = any(p_google_locations))
        and (p_after_source is null or (f.source, f.location) >= (p_after_source collate "C", p_after_location collate "C"))
    ), bounds as (
      select h.feed_id, h.source, h.location,
        min(h.observed) as first_obs,
        (array_agg(h.seq order by h.observed asc, h.seq asc))[1] as first_seq,
        max(h.observed) as last_obs,
        (array_agg(h.seq order by h.observed desc, h.seq desc))[1] as last_seq
      from topic_hits h
      group by h.feed_id, h.source, h.location
    )
    select b.feed_id, b.source, b.location,
      coalesce(prev_p.observed, b.first_obs) as win_start_obs,
      coalesce(prev_p.seq, b.first_seq) as win_start_seq,
      exit_p.observed as win_end_obs,
      exit_p.seq as win_end_seq
    from bounds b
    left join lateral (
      select p.observed, p.seq
      from radar_internal.feed_polls p
      where p.feed_id = b.feed_id and p.seq <= revision
        and (p.observed, p.seq) < (b.first_obs, b.first_seq)
        and p.total is not null
      order by p.observed desc, p.seq desc limit 1
    ) prev_p on true
    left join lateral (
      select p.observed, p.seq
      from radar_internal.feed_polls p
      where p.feed_id = b.feed_id and p.seq <= revision
        and (p.observed, p.seq) > (b.last_obs, b.last_seq)
        and p.total is not null
      order by p.observed asc, p.seq asc limit 1
    ) exit_p on true
    order by b.source, b.location
  loop
    if v_remaining = 0 then
      v_has_more := true;
      exit;
    end if;

    with window_polls as (
      select p.observed, p.seq, p.total, (p.total is not null) as is_success,
        (
          select min(r.rank)
          from radar_internal.topic_ranks r
          where r.title_id = any(v_title_ids) and r.seq = p.seq
        ) as raw_rank
      from radar_internal.feed_polls p
      where p.feed_id = rec.feed_id
        and p.seq <= revision
        and (p.observed, p.seq) >= (rec.win_start_obs, rec.win_start_seq)
        and (rec.win_end_obs is null or (p.observed, p.seq) <= (rec.win_end_obs, rec.win_end_seq))
    ), grouped as (
      select observed, seq, total, is_success, raw_rank,
        count(*) filter (where is_success) over (order by observed, seq) as success_group
      from window_polls
    ), carried as (
      select observed, seq, is_success,
        max(raw_rank) over (partition by success_group) as rank,
        max(total) over (partition by success_group) as total
      from grouped
    ), marked as (
      select observed, seq, is_success, rank, total,
        lag(rank) over (order by observed, seq) as prev_rank,
        lead(rank) over (order by observed, seq) as next_rank,
        lag(is_success) over (order by observed, seq) as prev_ok,
        lead(is_success) over (order by observed, seq) as next_ok,
        lag(seq) over (order by observed, seq) as prev_seq,
        lead(seq) over (order by observed, seq) as next_seq
      from carried
    ), kept as (
      select observed, seq, is_success, rank, total
      from marked
      where (
        rank is not null
        or prev_rank is not null
        or next_rank is not null
        or not is_success
        or not coalesce(prev_ok, true)
        or not coalesce(next_ok, true)
        or prev_seq is null
        or next_seq is null
      )
      and (
        p_after_source is null
        or (rec.source, rec.location) > (p_after_source collate "C", p_after_location collate "C")
        or (observed, seq) > (p_after_time collate "C", p_after_seq)
      )
      order by observed, seq
      limit v_remaining + 1
    ), numbered as (
      select observed, seq, is_success, rank, total,
        row_number() over (order by observed, seq) as rn,
        count(*) over () as total_returned
      from kept
    )
    select
      coalesce(jsonb_agg(
        jsonb_build_object('time', observed, 'rank', rank, 'total', total) ||
          case when is_success then '{}'::jsonb else '{"error":true}'::jsonb end
        order by observed, seq
      ) filter (where rn <= v_remaining), '[]'::jsonb),
      coalesce(max(total_returned), 0),
      (array_agg(observed order by observed desc, seq desc) filter (where rn <= v_remaining))[1],
      (array_agg(seq order by observed desc, seq desc) filter (where rn <= v_remaining))[1]
    into v_batch, v_count, v_feed_last_obs, v_feed_last_seq
    from numbered;

    if v_count > 0 then
      v_feeds := v_feeds || jsonb_build_array(
        jsonb_build_object('source', rec.source, 'locationId', rec.location, 'snapshots', v_batch)
      );
      v_last_source := rec.source;
      v_last_location := rec.location;
      v_last_observed := v_feed_last_obs;
      v_last_seq := v_feed_last_seq;
      if v_count > v_remaining then
        v_has_more := true;
        exit;
      end if;
      v_remaining := v_remaining - v_count;
    end if;
  end loop;

  return jsonb_build_object(
    'revision', revision,
    'feeds', v_feeds,
    'next', case when v_has_more then
      jsonb_build_array(v_last_source, v_last_location, v_last_observed, v_last_seq)
    end
  );
end;
$$;
revoke all on function public.read_trends_radar_replay_page(text[],text[],bigint,text,text,text,bigint,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_replay_page(text[],text[],bigint,text,text,text,bigint,integer)
  to anon;

create function public.read_trends_radar_live_delta(p_after_seq bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-radar-read-token';
  delta_limit constant integer := 4096;
  v_through bigint;
  result jsonb;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
  ) then
    raise exception using errcode='42501', message='Journal reader authorization required';
  end if;
  select coalesce(max(e.seq),0) into v_through from public.trends_radar_events e;
  if p_after_seq is null or p_after_seq < 0 or p_after_seq > v_through then
    raise exception using errcode='22023', message='Invalid live delta cursor';
  end if;
  if p_after_seq = v_through then
    return jsonb_build_object('through', v_through, 'unchanged', true);
  end if;

  with keys as (
    select distinct case when kind in ('attempt','success') then 'feeds'
      when kind in ('cycle','completed') then 'cycles' else 'directories' end as family, seq
    from radar_internal.live_heads
  ), groups as (
    select k.family, jsonb_agg(jsonb_build_array(k.seq, e.payload) order by k.seq) as entries
    from keys k join public.trends_radar_events e on e.seq = k.seq group by k.family
  ), changed as (
    select s.source, s.location, s.title_hash, s.title, s.earliest,
           (s.discovered).seq as disc_seq, (s.discovered).pos as disc_pos
    from radar_internal.live_sightings s
    where (s.discovered).seq > p_after_seq and (s.discovered).seq <= v_through
    union
    select s.source, s.location, s.title_hash, s.title, s.earliest,
           (s.discovered).seq as disc_seq, (s.discovered).pos as disc_pos
    from radar_internal.live_sighting_revisions r
    join radar_internal.live_sightings s
      on s.source = r.source and s.location = r.location and s.title_hash = r.title_hash
    where r.superseded_at > p_after_seq and r.superseded_at <= v_through
      and (s.discovered).seq <= v_through
  ), bounded as materialized (
    select * from changed order by disc_seq, disc_pos limit delta_limit + 1
  )
  select jsonb_build_object(
    'through', v_through,
    'unchanged', false,
    'truncated', (select count(*) from bounded) > delta_limit,
    'feeds', coalesce((select entries from groups where family='feeds'), '[]'::jsonb),
    'cycles', coalesce((select entries from groups where family='cycles'), '[]'::jsonb),
    'directories', coalesce((select entries from groups where family='directories'), '[]'::jsonb),
    'sightings', case when (select count(*) from bounded) > delta_limit then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_array(b.source, b.location, b.title,
        (b.earliest).observed, (b.earliest).seq, (b.earliest).pos, (b.earliest).details,
        b.disc_seq, b.disc_pos) order by b.disc_seq, b.disc_pos)
      from bounded b
    ), '[]'::jsonb) end
  ) into result;
  return result;
end;
$$;
revoke all on function public.read_trends_radar_live_delta(bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_live_delta(bigint) to anon;

create or replace function public.read_trends_radar_x_titles()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(pg_catalog.current_setting('request.headers', true), '')::jsonb ->> 'x-radar-read-token';
  titles jsonb;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k
    where k.token_hash = pg_catalog.sha256(pg_catalog.convert_to(token, 'UTF8'))
  ) then
    raise exception using errcode = '42501', message = 'Journal reader authorization required';
  end if;
  select coalesce(jsonb_agg(t.title order by t.last_seq desc, t.last_pos desc), '[]'::jsonb) into titles
  from radar_internal.x_titles t;
  return titles;
end;
$$;
revoke all on function public.read_trends_radar_x_titles() from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_x_titles() to anon;
