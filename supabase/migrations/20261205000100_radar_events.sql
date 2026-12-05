-- The hosted collector and the Node reader use the same journal event format.
create table public.trends_radar_events (
  seq bigint generated always as identity primary key,
  event_key text not null unique,
  payload jsonb not null check (
    jsonb_typeof(payload) = 'object'
    and payload ?& array['type', 'time']
    and payload->>'type' in ('feed', 'directory', 'cycle')
  )
);

alter table public.trends_radar_events enable row level security;
revoke all on public.trends_radar_events from public, anon, authenticated;
revoke all on sequence public.trends_radar_events_seq_seq from public, anon, authenticated;
grant select, insert on public.trends_radar_events to service_role;
grant usage on sequence public.trends_radar_events_seq_seq to service_role;

create function public.append_trends_radar_events(batch jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if batch is null or jsonb_typeof(batch) <> 'array' then
    raise exception 'Expected an array of journal events';
  end if;

  -- Readers resume after the highest visible sequence. Serialize appends so a
  -- concurrent transaction cannot commit a lower sequence after a higher one.
  perform pg_catalog.pg_advisory_xact_lock(435862311726266::bigint);
  insert into public.trends_radar_events (event_key, payload)
    select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(value::text, 'UTF8')), 'hex'), value
    from pg_catalog.jsonb_array_elements(batch) with ordinality as entry(value, position)
    order by position
    on conflict (event_key) do nothing;
end
$$;

revoke all on function public.append_trends_radar_events(jsonb) from public, anon, authenticated;
grant execute on function public.append_trends_radar_events(jsonb) to service_role;
