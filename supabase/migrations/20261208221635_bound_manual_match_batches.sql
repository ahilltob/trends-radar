-- One focused batch can contain only headline searches, which are more
-- expensive than searching from a single trend. Keep the normal batch size.
alter function public.plan_trends_radar_matches(integer,text) set schema radar_internal;
revoke all on function radar_internal.plan_trends_radar_matches(integer,text)
  from public,anon,authenticated,service_role;

create function public.plan_trends_radar_matches(p_limit integer,p_model text)
returns integer language plpgsql security definer set search_path='' as $$
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid search request'; end if;
  if exists(select 1 from radar_internal.match_manual_window where singleton and expires_at>now()) then
    p_limit:=least(p_limit,8);
  end if;
  return radar_internal.plan_trends_radar_matches(p_limit,p_model);
end $$;

revoke all on function public.plan_trends_radar_matches(integer,text) from public,anon,authenticated,service_role;
grant execute on function public.plan_trends_radar_matches(integer,text) to service_role;
