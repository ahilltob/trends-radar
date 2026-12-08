-- Live and feed status do not need every historical rank poll. Keep only
-- the journal rows needed to reconstruct their read model on a cold start.
create table radar_internal.live_heads (
  kind text not null,
  source text not null,
  location text not null,
  sort_time text collate "C" not null,
  seq bigint not null,
  primary key (kind, source, location)
);
create type radar_internal.live_journal_order as (seq bigint, pos integer);
create type radar_internal.live_observation as (observed text collate "C", seq bigint, pos integer, details jsonb);
create table radar_internal.live_sightings (
  source text not null,
  location text not null,
  title_hash bytea not null,
  title text not null,
  earliest radar_internal.live_observation not null,
  discovered radar_internal.live_journal_order not null,
  primary key (source, location, title_hash)
);
alter table radar_internal.live_heads enable row level security;
alter table radar_internal.live_sightings enable row level security;
revoke all on radar_internal.live_heads, radar_internal.live_sightings from public, anon, authenticated, service_role;

create function radar_internal.project_live_events(first_seq bigint, last_seq bigint)
returns void language plpgsql set search_path = '' as $$
begin
  -- Feed heads follow observation time; directory and cycle updates follow
  -- journal order. A failed feed attempt must retain the last good snapshot.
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

  -- Preserve the raw spelling so the JS reducer remains the single authority
  -- for topic identity. Capture time chooses the earliest sighting, whereas
  -- insertion order chooses the title first displayed for a canonical topic.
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
end;
$$;
revoke all on function radar_internal.project_live_events(bigint,bigint) from public, anon, authenticated, service_role;

create function radar_internal.track_live_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare first_seq bigint; last_seq bigint;
begin
  select min(e.seq), max(e.seq) into first_seq, last_seq from inserted_events e;
  if first_seq is not null then perform radar_internal.project_live_events(first_seq,last_seq); end if;
  return null;
end;
$$;
revoke all on function radar_internal.track_live_events() from public, anon, authenticated, service_role;
create trigger track_live_events after insert on public.trends_radar_events
referencing new table as inserted_events for each statement execute function radar_internal.track_live_events();

-- Installing the trigger and bootstrapping in the same transaction prevents a
-- writer from committing between backfill and cutover. Bound each sort by rows.
do $$
declare previous_seq bigint := 0; last_seq bigint;
begin
  loop
    select max(p.seq) into last_seq from (
      select seq from public.trends_radar_events where seq > previous_seq order by seq limit 1500
    ) p;
    exit when last_seq is null;
    perform radar_internal.project_live_events(previous_seq+1,last_seq);
    previous_seq := last_seq;
  end loop;
end;
$$;

create function public.read_trends_radar_live_snapshot(include_sightings boolean default true)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-radar-read-token';
  result jsonb;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
  ) then
    raise exception using errcode='42501', message='Journal reader authorization required';
  end if;
  -- All parts share this statement's snapshot, including the cursor for tail reads.
  with keys as (
    select distinct case when kind in ('attempt','success') then 'feeds'
      when kind in ('cycle','completed') then 'cycles' else 'directories' end as family, seq
    from radar_internal.live_heads
  ), groups as (
    select k.family,jsonb_agg(jsonb_build_array(k.seq,e.payload) order by k.seq) as entries
    from keys k join public.trends_radar_events e on e.seq=k.seq group by k.family
  )
  select jsonb_build_object(
    'through',(select coalesce(max(seq),0) from public.trends_radar_events),
    'feeds',coalesce((select entries from groups where family='feeds'),'[]'::jsonb),
    'cycles',coalesce((select entries from groups where family='cycles'),'[]'::jsonb),
    'directories',coalesce((select entries from groups where family='directories'),'[]'::jsonb),
    'sightings',case when include_sightings then coalesce((
      select jsonb_agg(jsonb_build_array(s.source,s.location,s.title,
        (s.earliest).observed,(s.earliest).seq,(s.earliest).pos,(s.earliest).details,
        (s.discovered).seq,(s.discovered).pos) order by (s.discovered).seq,(s.discovered).pos)
      from radar_internal.live_sightings s
    ),'[]'::jsonb) else '[]'::jsonb end
  ) into result;
  return result;
end;
$$;
revoke all on function public.read_trends_radar_live_snapshot(boolean) from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_live_snapshot(boolean) to anon;
