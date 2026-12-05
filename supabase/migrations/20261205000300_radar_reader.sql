-- Register a SHA-256 digest in this private table, never the reader's secret.
-- Multiple digests allow a new deployment to start before the old key is revoked.
create table radar_internal.reader_keys (
  token_hash bytea primary key check (pg_catalog.octet_length(token_hash) = 32)
);
alter table radar_internal.reader_keys enable row level security;
revoke all on radar_internal.reader_keys from public, anon, authenticated, service_role;

create function public.read_trends_radar_events(after_seq bigint)
returns table(seq bigint, payload jsonb)
language plpgsql stable security definer set search_path = '' as $$
declare
  provided_token text := nullif(pg_catalog.current_setting('request.headers', true), '')::jsonb ->> 'x-radar-read-token';
begin
  if provided_token is null or provided_token !~ '^[A-Za-z0-9_-]{43}$' or
      not exists (
        select 1 from radar_internal.reader_keys k
        where k.token_hash = pg_catalog.sha256(pg_catalog.convert_to(provided_token, 'UTF8'))
      ) then
    raise exception using errcode = '42501', message = 'Journal reader authorization required';
  end if;
  if after_seq is null or after_seq < 0 then
    raise exception using errcode = '22023', message = 'Invalid journal cursor';
  end if;
  return query
    select e.seq, e.payload from public.trends_radar_events e
    where e.seq > after_seq
    order by e.seq
    limit 200;
end;
$$;

revoke all on function public.read_trends_radar_events(bigint) from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_events(bigint) to anon;
