-- Live heads and sightings are read separately. Seek directly to the next
-- discovery instead of sorting and encoding the complete archive each time.
create index live_sightings_discovery_idx on radar_internal.live_sightings
  (((discovered).seq), ((discovered).pos));

-- A backdated append can replace an existing earliest observation while a
-- reader is paging. Preserve the replaced observation for that checkpoint.
create table radar_internal.live_sighting_revisions (
  source text not null,
  location text not null,
  title_hash bytea not null,
  superseded_at bigint not null,
  earliest radar_internal.live_observation not null,
  primary key (source, location, title_hash, superseded_at)
);
alter table radar_internal.live_sighting_revisions enable row level security;
revoke all on radar_internal.live_sighting_revisions from public, anon, authenticated, service_role;

create function radar_internal.remember_live_sighting() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into radar_internal.live_sighting_revisions (source, location, title_hash, superseded_at, earliest)
  values (old.source, old.location, old.title_hash, (new.earliest).seq, old.earliest);
  return null;
end;
$$;
revoke all on function radar_internal.remember_live_sighting() from public, anon, authenticated, service_role;

create trigger remember_live_sighting after update of earliest on radar_internal.live_sightings
for each row when ((old.earliest).seq < (new.earliest).seq)
execute function radar_internal.remember_live_sighting();

create function public.read_trends_radar_live_sightings(
  p_through bigint, p_after_seq bigint default 0, p_after_pos integer default 0,
  p_until_seq bigint default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-radar-read-token';
  page_size constant integer := 2048;
  until_seq bigint := coalesce(p_until_seq,p_through);
  result jsonb;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
  ) then
    raise exception using errcode='42501', message='Journal reader authorization required';
  end if;
  if p_through is null or p_after_seq is null or p_after_pos is null or
     p_after_seq < 0 or p_after_pos < 0 or p_after_seq > until_seq or until_seq > p_through or
     p_through > (select coalesce(max(seq),0) from public.trends_radar_events) then
    raise exception using errcode='22023', message='Invalid live sightings cursor';
  end if;

  -- The caller supplies the committed checkpoint from the heads RPC. One
  -- extra row determines whether there is a next page, even within one feed.
  with windowed as materialized (
    select s.source, s.location, s.title_hash, s.title, s.earliest,
           (s.discovered).seq as seq, (s.discovered).pos as pos
    from radar_internal.live_sightings s
    where ((s.discovered).seq,(s.discovered).pos) > (p_after_seq,p_after_pos)
      and (s.discovered).seq <= until_seq
    order by (s.discovered).seq,(s.discovered).pos limit page_size+1
  ), page as materialized (
    select w.source, w.location, w.title, w.seq, w.pos,
           case when (w.earliest).seq <= p_through then w.earliest else (
             select h.earliest from radar_internal.live_sighting_revisions h
             where h.source=w.source and h.location=w.location and h.title_hash=w.title_hash
               and h.superseded_at > p_through
             order by h.superseded_at limit 1
           ) end as observation
    from windowed w order by w.seq,w.pos limit page_size
  )
  select jsonb_build_object(
    'through',p_through,
    'sightings',coalesce(jsonb_agg(jsonb_build_array(p.source,p.location,p.title,
      (p.observation).observed,(p.observation).seq,(p.observation).pos,(p.observation).details,
      p.seq,p.pos) order by p.seq,p.pos),'[]'::jsonb),
    'next',case when (select count(*) from windowed) > page_size then (
      select jsonb_build_array(w.seq,w.pos) from windowed w order by w.seq desc,w.pos desc offset 1 limit 1
    ) end
  ) into result from page p;
  return result;
end;
$$;
revoke all on function public.read_trends_radar_live_sightings(bigint,bigint,integer,bigint) from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_live_sightings(bigint,bigint,integer,bigint) to anon;
