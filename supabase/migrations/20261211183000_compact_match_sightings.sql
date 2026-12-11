-- Keep one earliest (seen_at, location) per (topic, 15-minute cycle) in match_sightings
-- and bound manual-window headline batches to stay well inside the 8s service_role timeout.

create or replace function public.sync_trends_radar_match_inputs(p_limit integer default 200) returns jsonb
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
    ), per_cycle as (
      select distinct on (k.id, date_bin('15 minutes', k.seen_at, timestamptz '2000-01-01 00:00:00+00'))
        k.id as topic, k.seen_at, k.location
      from keyed k join touched t using(id)
      order by k.id, date_bin('15 minutes', k.seen_at, timestamptz '2000-01-01 00:00:00+00'), k.seen_at, k.location
    )
    insert into radar_internal.match_sightings(topic,seen_at,location)
      select c.topic, c.seen_at, c.location
      from per_cycle c
      where not exists (
        select 1 from radar_internal.match_sightings s
        where s.topic = c.topic
          and s.seen_at >= date_bin('15 minutes', c.seen_at, timestamptz '2000-01-01 00:00:00+00')
          and s.seen_at < date_bin('15 minutes', c.seen_at, timestamptz '2000-01-01 00:00:00+00') + interval '15 minutes'
          and (s.seen_at, s.location) <= (c.seen_at, c.location)
      )
      on conflict do nothing;
    update radar_internal.match_cursor set seq=high_seq where singleton;
  end if;
  return jsonb_build_object('events',n,'remaining',exists(select from public.trends_radar_events
    where seq>coalesce(high_seq,cursor_seq)));
end $$;

create or replace function public.plan_trends_radar_matches(p_limit integer,p_model text)
returns integer language plpgsql security definer set search_path='' as $$
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid search request'; end if;
  if exists(select 1 from radar_internal.match_manual_window where singleton and expires_at>now()) then
    p_limit:=least(p_limit,2);
  end if;
  return radar_internal.plan_trends_radar_matches(p_limit,p_model);
end $$;
