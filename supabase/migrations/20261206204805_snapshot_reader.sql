create or replace function public.read_trends_radar_page(after_seq bigint, through_seq bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(pg_catalog.current_setting('request.headers', true), '')::jsonb ->> 'x-radar-read-token';
  -- The anon API has a three-second statement timeout. Bound JSON aggregation
  -- work per request, including pages that contain large feed snapshots.
  page_size constant integer := 300;
  ceiling bigint := through_seq;
  cursors jsonb := '[]'::jsonb;
  entries jsonb;
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k
    where k.token_hash = pg_catalog.sha256(pg_catalog.convert_to(token, 'UTF8'))
  ) then
    raise exception using errcode = '42501', message = 'Journal reader authorization required';
  end if;
  if after_seq is null or after_seq < 0 or through_seq < after_seq then
    raise exception using errcode = '22023', message = 'Invalid journal cursor';
  end if;
  if ceiling is null then
    select coalesce(max(e.seq), 0) into ceiling from public.trends_radar_events e;
    -- Sequence IDs may have gaps after duplicate appends. Size pages by actual
    -- visible rows. This plan only needs the primary key index.
    select coalesce(jsonb_agg(p.seq order by p.seq), '[]'::jsonb) into cursors
    from (
      select e.seq, row_number() over (order by e.seq) as position
      from public.trends_radar_events e where e.seq > after_seq and e.seq <= ceiling
    ) p where p.position % page_size = 0 and p.seq < ceiling;
  end if;
  select coalesce(jsonb_agg(jsonb_build_array(p.seq, p.payload) order by p.seq), '[]'::jsonb) into entries
  from (
    select e.seq, e.payload from public.trends_radar_events e
    where e.seq > after_seq and e.seq <= ceiling order by e.seq limit page_size
  ) p;
  return jsonb_build_object('through', ceiling, 'cursors', cursors, 'rows', entries);
end;
$$;

revoke all on function public.read_trends_radar_page(bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_page(bigint, bigint) to anon;

-- Only successful X feed snapshots can supply a saved post-search term.
create index trends_radar_successful_x_feeds_idx on public.trends_radar_events (seq desc)
where payload->>'type' = 'feed' and payload->>'source' = 'x' and coalesce(payload->>'error', '') = '';

create function public.read_trends_radar_x_titles()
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
  select coalesce(jsonb_agg(m.title order by m.seq desc, m.position desc), '[]'::jsonb) into titles
  from (
    select distinct on (r.row->>'title') r.row->>'title' as title, e.seq, r.position
    from public.trends_radar_events e
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e.payload->'rows') = 'array' then e.payload->'rows' else '[]'::jsonb end
    ) with ordinality as r(row, position)
    where e.payload->>'type' = 'feed' and e.payload->>'source' = 'x' and coalesce(e.payload->>'error', '') = ''
      and jsonb_typeof(r.row->'title') = 'string' and btrim(r.row->>'title') <> ''
    order by r.row->>'title', e.seq desc, r.position desc
  ) m;
  return titles;
end;
$$;

revoke all on function public.read_trends_radar_x_titles() from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_x_titles() to anon;
