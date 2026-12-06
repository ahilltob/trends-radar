begin;
do $$
declare fixture text := '99999999999999999999.9999999999';
begin
  if not public.reserve_trends_radar_runner(fixture,'claimReviews',8) then raise exception 'Valid reservation rejected'; end if;
  if (select (units->>'claimReviews')::integer from radar_internal.match_runner_usage where scope='run.'||fixture)<>8 then
    raise exception 'Wrong review count';
  end if;
  update radar_internal.match_runner_usage set calls=256 where scope='run.'||fixture;
  if public.reserve_trends_radar_runner(fixture,'sync',1) then raise exception 'Run cap bypassed'; end if;
  begin
    perform public.reserve_trends_radar_runner(fixture,'finishEmbeddings',49);
    raise exception 'Oversized batch accepted';
  exception when invalid_parameter_value then null;
  end;
end $$;
set local role anon;
do $$
begin
  begin
    perform public.reserve_trends_radar_runner('1.1','sync',1);
    raise exception 'Anonymous workflow reservation accepted';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
