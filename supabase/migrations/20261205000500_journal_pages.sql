-- A cold reader gets one page and the keyset cursors for all remaining pages.
-- Those pages share a committed high-water mark and can be fetched concurrently.
create function public.read_trends_radar_page(after_seq bigint, through_seq bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(pg_catalog.current_setting('request.headers', true), '')::jsonb ->> 'x-radar-read-token';
  page_size constant integer := 1000;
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
