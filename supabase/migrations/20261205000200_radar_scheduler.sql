-- Starts no jobs until an operator calls radar_internal.start_collection().
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;
create schema radar_internal;
revoke all on schema radar_internal from public, anon, authenticated;

create table radar_internal.settings (
  singleton boolean primary key default true check (singleton),
  project_url text not null,
  google_enabled boolean not null,
  x_enabled boolean not null
);
create table radar_internal.polls (
  source text not null check (source in ('google','x')),
  bucket timestamptz not null,
  shard integer not null check (shard >= 0 and shard < 15 and (source = 'google' or shard = 0)),
  claimed_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  ok integer not null default 0,
  failed integer not null default 0,
  skipped integer not null default 0,
  error text,
  retry_at timestamptz,
  primary key (source, bucket, shard)
);
create index on radar_internal.polls (source, retry_at) where retry_at is not null;

create function public.claim_trends_radar_poll(p_source text, p_shard integer, p_token text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  expected text;
  slot timestamptz;
  width interval;
begin
  select decrypted_secret into expected from vault.decrypted_secrets where name = 'trends_radar_cron_token';
  if expected is null or p_token is distinct from expected then
    raise exception using errcode = '42501', message = 'Scheduler authorization required';
  end if;
  if not exists (select 1 from radar_internal.settings where
      (p_source = 'google' and google_enabled) or (p_source = 'x' and x_enabled)) then return null; end if;
  if exists (select 1 from radar_internal.polls where source = p_source and retry_at > now()) then return null; end if;
  width := case when p_source = 'google' then interval '15 minutes' else interval '1 hour' end;
  slot := date_bin(width, now(), timestamptz '2000-01-01 00:00:00+00');
  insert into radar_internal.polls(source, bucket, shard) values(p_source, slot, p_shard)
    on conflict do nothing;
  if not found then return null; end if;
  return slot;
end;
$$;

create function public.finish_trends_radar_poll(p_source text, p_shard integer, p_bucket timestamptz,
  p_events jsonb, p_summary jsonb, p_coverage text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  finished timestamptz;
  cycle jsonb;
  schedule_interval interval;
  group_count integer;
begin
  -- Serialize the rolling cycle summary if two groups complete together.
  perform pg_advisory_xact_lock(hashtext('radar-' || p_source), floor(extract(epoch from p_bucket)/60)::integer);
  finished := clock_timestamp();
  update radar_internal.polls set finished_at = finished, ok = (p_summary->>'ok')::int,
    failed = (p_summary->>'failed')::int, skipped = (p_summary->>'skipped')::int,
    error = p_summary->>'error', retry_at = (p_summary->>'retryAt')::timestamptz
   where source = p_source and bucket = p_bucket and shard = p_shard and finished_at is null;
  if not found then return; end if;
  schedule_interval := case when p_source = 'google' then interval '15 minutes' else interval '1 hour' end;
  group_count := case when p_source = 'google' then 15 else 1 end;
  select jsonb_strip_nulls(jsonb_build_object(
    'type','cycle', 'source',p_source, 'time',finished, 'completedAt',finished,
    'startedAt',min(claimed_at), 'nextScheduledAt',greatest(p_bucket + schedule_interval, max(retry_at)),
    'ok',sum(ok), 'failed',sum(failed), 'skipped',sum(skipped), 'googleCoverage',p_coverage,
    'error',max(error),
    'state',case when count(*) < group_count then 'collecting'
      when sum(ok) = 0 and max(error) is not null then 'error'
      when sum(failed + skipped) > 0 or max(error) is not null then 'partial' else 'ready' end
  )) into cycle from radar_internal.polls
     where source = p_source and bucket = p_bucket and finished_at is not null;
  perform public.append_trends_radar_events(p_events || jsonb_build_array(cycle));
end;
$$;

revoke all on function public.claim_trends_radar_poll(text,integer,text) from public, anon, authenticated;
revoke all on function public.finish_trends_radar_poll(text,integer,timestamptz,jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function public.claim_trends_radar_poll(text,integer,text) to service_role;
grant execute on function public.finish_trends_radar_poll(text,integer,timestamptz,jsonb,jsonb,text) to service_role;

create function radar_internal.enqueue(p_source text, p_shard integer)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  endpoint text;
  token text;
begin
  select project_url || '/functions/v1/radar-collect' into endpoint from radar_internal.settings
    where (p_source = 'google' and google_enabled) or (p_source = 'x' and x_enabled);
  if endpoint is null then return null; end if;
  select decrypted_secret into strict token from vault.decrypted_secrets where name = 'trends_radar_cron_token';
  return net.http_post(url := endpoint, headers := jsonb_build_object('Content-Type','application/json','x-radar-cron',token),
    body := jsonb_build_object('source',p_source,'shard',p_shard), timeout_milliseconds := 140000);
end;
$$;

create function radar_internal.stop_collection()
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update radar_internal.settings set google_enabled = false, x_enabled = false;
  perform cron.unschedule(jobid) from cron.job where jobname in ('trends-radar-google','trends-radar-x');
end;
$$;

create function radar_internal.start_collection(p_project_url text, p_enable_x boolean default false)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_project_url is null or p_project_url !~ '^https://[a-z0-9-]+\.supabase\.co$' then
    raise exception 'Use the project URL from the Supabase dashboard without a trailing slash';
  end if;
  perform radar_internal.stop_collection();
  if not exists (select 1 from vault.decrypted_secrets where name = 'trends_radar_cron_token') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'trends_radar_cron_token', 'Only permits scheduled trend collection');
  end if;
  insert into radar_internal.settings(project_url,google_enabled,x_enabled) values (p_project_url,true,p_enable_x)
    on conflict(singleton) do update set project_url=excluded.project_url,google_enabled=true,x_enabled=excluded.x_enabled;
  perform cron.schedule('trends-radar-google','* * * * *',
    'select radar_internal.enqueue(''google'',extract(minute from now() at time zone ''UTC'')::integer % 15)');
  perform radar_internal.enqueue('google',0); -- Immediately checks both national feeds.
  if p_enable_x then
    perform cron.schedule('trends-radar-x','0 * * * *','select radar_internal.enqueue(''x'',0)');
    perform radar_internal.enqueue('x',0);
  end if;
end;
$$;
revoke all on all functions in schema radar_internal from public, anon, authenticated;
