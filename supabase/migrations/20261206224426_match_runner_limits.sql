create table radar_internal.match_runner_usage (
  scope text primary key,
  calls integer not null default 0,
  units jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null
);
alter table radar_internal.match_runner_usage enable row level security;
revoke all on radar_internal.match_runner_usage from public,anon,authenticated,service_role;

-- The Edge relay verifies the signed GitHub identity before reserving any work.
-- Both a workflow run and all runs in the same UTC day have bounded usage.
create function public.reserve_trends_radar_runner(p_run text,p_op text,p_units integer)
returns boolean language plpgsql volatile security definer set search_path='' as $$
declare
  run_scope text := 'run.' || p_run;
  day_scope text := 'day.' || (now() at time zone 'UTC')::date::text;
  batch_limit integer;
  run_limit integer;
  day_limit integer;
begin
  select cap,per_run,per_day into batch_limit,run_limit,day_limit
  from (values ('sync',300,24000,300000),('plan',64,6144,90000),
       ('claimEmbeddings',48,4608,64000),('finishEmbeddings',48,4608,64000),
       ('claimReviews',8,512,32000),('finishReviews',8,512,32000)) as ops(name,cap,per_run,per_day)
  where name=p_op;
  if p_run is null or p_run !~ '^[0-9]{1,20}\.[0-9]{1,10}$' or batch_limit is null
      or p_units is null or p_units not between 1 and batch_limit then
    raise exception using errcode='22023',message='Invalid workflow reservation';
  end if;
  delete from radar_internal.match_runner_usage where expires_at<now();
  insert into radar_internal.match_runner_usage(scope,expires_at) values
    (day_scope,now()+interval '2 days'),(run_scope,now()+interval '2 days') on conflict do nothing;
  perform 1 from radar_internal.match_runner_usage
    where scope in (day_scope,run_scope) order by scope for update;
  if exists(select from radar_internal.match_runner_usage where scope in (day_scope,run_scope) and (
       calls>=case when scope=run_scope then 256 else 20000 end or
       coalesce((units->>p_op)::integer,0)+p_units>case when scope=run_scope then run_limit else day_limit end)) then
    return false;
  end if;
  update radar_internal.match_runner_usage set calls=calls+1,
    units=units || jsonb_build_object(p_op,coalesce((units->>p_op)::integer,0)+p_units)
    where scope in (day_scope,run_scope);
  return true;
end $$;
revoke all on function public.reserve_trends_radar_runner(text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.reserve_trends_radar_runner(text,text,integer) to service_role;
