-- Only the cron worker can mint a one-use ticket for a particular model input.
create table radar_internal.match_schedule (
  singleton boolean primary key default true check (singleton),
  project_url text not null,
  gateway_url text not null,
  enabled boolean not null default false
);
create table radar_internal.match_model_grants (
  token_hash bytea primary key,
  body_digest text not null,
  expires_at timestamptz not null
);
alter table radar_internal.match_schedule enable row level security;
alter table radar_internal.match_model_grants enable row level security;
revoke all on radar_internal.match_schedule, radar_internal.match_model_grants from public, anon, authenticated, service_role;

create function public.authorize_trends_radar_match(p_token text)
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' or not exists (
    select 1 from vault.decrypted_secrets where name='trends_radar_cron_token' and decrypted_secret=p_token
  ) then raise exception using errcode='42501', message='Scheduler authorization required'; end if;
  return (select gateway_url from radar_internal.match_schedule where enabled);
end;
$$;

create function public.issue_trends_radar_model_grant(p_digest text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  ticket text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if p_digest is null or p_digest !~ '^[a-f0-9]{64}$' then
    raise exception using errcode='22023',message='Expected a SHA-256 input digest';
  end if;
  delete from radar_internal.match_model_grants where expires_at <= clock_timestamp();
  insert into radar_internal.match_model_grants values
    (sha256(convert_to(ticket,'UTF8')), p_digest, clock_timestamp() + interval '90 seconds');
  return ticket;
end;
$$;

create function public.consume_trends_radar_model_grant(p_token text,p_digest text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  reader text := nullif(current_setting('request.headers',true),'')::jsonb->>'x-radar-read-token';
begin
  if reader is null or reader !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys where token_hash=sha256(convert_to(reader,'UTF8'))
  ) then raise exception using errcode='42501', message='Journal reader authorization required'; end if;
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from radar_internal.match_model_grants
    where token_hash=sha256(convert_to(p_token,'UTF8')) and body_digest=p_digest and expires_at>clock_timestamp();
  return found;
end;
$$;
revoke all on function public.authorize_trends_radar_match(text), public.issue_trends_radar_model_grant(text),
  public.consume_trends_radar_model_grant(text,text) from public, anon, authenticated, service_role;
grant execute on function public.authorize_trends_radar_match(text), public.issue_trends_radar_model_grant(text) to service_role;
grant execute on function public.consume_trends_radar_model_grant(text,text) to anon;

create function radar_internal.enqueue_match()
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  endpoint text;
  credential text;
begin
  select project_url || '/functions/v1/radar-match' into endpoint from radar_internal.match_schedule where enabled;
  if endpoint is null then return null; end if;
  select decrypted_secret into strict credential from vault.decrypted_secrets where name='trends_radar_cron_token';
  return net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','x-radar-cron',credential),
    body:='{}'::jsonb,timeout_milliseconds:=140000);
end;
$$;
create function radar_internal.start_match_collection(p_project_url text, p_gateway_url text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_project_url is null or p_project_url !~ '^https://[a-z0-9-]+\.supabase\.co$' or
     p_gateway_url is null or p_gateway_url !~ '^https://[a-zA-Z0-9.-]+/api/match-model$' then
    raise exception using errcode='22023',message='Use the Supabase project origin and deployed HTTPS model route';
  end if;
  if not exists(select 1 from vault.decrypted_secrets where name='trends_radar_cron_token') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),
      'trends_radar_cron_token','Authorizes Trends Radar collection');
  end if;
  insert into radar_internal.match_schedule(singleton,project_url,gateway_url,enabled) values(true,p_project_url,p_gateway_url,true)
    on conflict(singleton) do update set project_url=excluded.project_url,gateway_url=excluded.gateway_url,enabled=true;
  perform cron.schedule('trends-radar-semantic-matches','* * * * *','select radar_internal.enqueue_match()');
  perform radar_internal.enqueue_match();
end;
$$;
create function radar_internal.stop_match_collection()
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update radar_internal.match_schedule set enabled=false where enabled;
  perform cron.unschedule(jobid) from cron.job where jobname='trends-radar-semantic-matches';
end;
$$;
revoke all on function radar_internal.enqueue_match(),radar_internal.start_match_collection(text,text),
  radar_internal.stop_match_collection() from public,anon,authenticated,service_role;
