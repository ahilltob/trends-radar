-- The server hashes the selected live source, topic, place and saved feed episode.
-- The cache contains source-backed research only. Map facts are read at request time.
create table radar_internal.ask_verified_cache (
  cache_key text primary key check (cache_key ~ '^[0-9a-f]{64}$'),
  payload jsonb not null check (octet_length(payload::text) <= 32768),
  quality integer not null check (quality between 0 and 100),
  expires_at timestamptz not null
);
create index ask_verified_cache_expiry on radar_internal.ask_verified_cache(expires_at,cache_key);
alter table radar_internal.ask_verified_cache enable row level security;
revoke all on radar_internal.ask_verified_cache from public, anon, authenticated, service_role;

create function public.read_trends_radar_ask_cache(p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform radar_internal.check_ask_budget_access();
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='22023', message='Invalid Ask cache key';
  end if;
  return (select payload from radar_internal.ask_verified_cache
    where cache_key=p_key and expires_at > statement_timestamp());
end;
$$;
revoke all on function public.read_trends_radar_ask_cache(text) from public, anon, authenticated, service_role;
grant execute on function public.read_trends_radar_ask_cache(text) to anon;

create function public.write_trends_radar_ask_cache(p_key text, p_payload jsonb, p_quality integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  written_at timestamptz;
  winner radar_internal.ask_verified_cache%rowtype;
begin
  perform radar_internal.check_ask_budget_access();
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_quality is null or p_quality not between 0 and 100
      or jsonb_typeof(p_payload) is distinct from 'object'
      or octet_length(p_payload::text) > 32768
      or p_payload - 'claims' - 'researchContext' <> '{}'::jsonb
      or jsonb_typeof(p_payload->'claims') is distinct from 'array'
      or jsonb_typeof(p_payload->'researchContext') is distinct from 'object'
      or jsonb_typeof(p_payload#>'{researchContext,topic}') is distinct from 'string'
      or jsonb_typeof(p_payload#>'{researchContext,articles}') is distinct from 'array' then
    raise exception using errcode='22023', message='Invalid Ask cache input';
  end if;
  if jsonb_array_length(p_payload->'claims') not between 1 and 3
      or jsonb_array_length(p_payload#>'{researchContext,articles}') not between 1 and 4
      or length(trim(p_payload#>>'{researchContext,topic}')) = 0
      or not (p_payload->'claims' @> '[{"kind":"likely_trigger"}]'::jsonb) then
    raise exception using errcode='22023', message='Expected a sourced trend explanation';
  end if;

  -- Writes are rare and bounded by the monthly Ask allowance. A single lock
  -- orders eviction and competing writes across all warm server instances.
  perform pg_advisory_xact_lock(hashtext('trends-radar-ask-cache'), 1);
  written_at := clock_timestamp();
  delete from radar_internal.ask_verified_cache where expires_at <= written_at;
  select * into winner from radar_internal.ask_verified_cache where cache_key=p_key;
  if found then
    if winner.quality >= p_quality then return winner.payload; end if;
    update radar_internal.ask_verified_cache set payload=p_payload, quality=p_quality where cache_key=p_key;
  else
    if (select count(*) from radar_internal.ask_verified_cache) >= 1024 then
      delete from radar_internal.ask_verified_cache where cache_key = (
        select cache_key from radar_internal.ask_verified_cache order by expires_at,cache_key limit 1
      );
    end if;
    insert into radar_internal.ask_verified_cache(cache_key,payload,quality,expires_at)
      values (p_key,p_payload,p_quality,written_at + interval '30 minutes');
  end if;
  return p_payload;
end;
$$;
revoke all on function public.write_trends_radar_ask_cache(text,jsonb,integer) from public, anon, authenticated, service_role;
grant execute on function public.write_trends_radar_ask_cache(text,jsonb,integer) to anon;
