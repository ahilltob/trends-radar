begin;
insert into radar_internal.x_cache_keys values(sha256(convert_to(repeat('x',43),'UTF8')));
set local role anon;
do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  topic text := 'live-c3Rvcnk';
  result jsonb;
begin
  perform set_config('request.headers', '{"x-radar-read-token":"journal-only"}',true);
  begin
    perform public.claim_trends_radar_x_posts(topic,a);
    raise exception 'Journal key alone authorized an X cache operation';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.headers', json_build_object('x-radar-x-cache-token',repeat('x',43))::text,true);
  if public.claim_trends_radar_x_posts(topic,a)->>'state' <> 'owner' then raise exception 'Missing initial owner'; end if;
  if public.claim_trends_radar_x_posts(topic,b)->>'state' <> 'pending' then raise exception 'Duplicate paid claim'; end if;
  begin
    perform public.finish_trends_radar_x_posts(topic,b,'ready','[]',null);
    raise exception 'Different worker completed someone else''s lookup';
  exception when no_data_found then null;
  end;
  result := public.finish_trends_radar_x_posts(topic,a,'ready','[]',null);
  if result->>'state' <> 'ready' or result->'posts' <> '[]'::jsonb
    or result <> public.claim_trends_radar_x_posts(topic,b) then raise exception 'Empty lookup was not reusable'; end if;
  perform public.claim_trends_radar_x_posts('live-YQ',a);
  perform public.finish_trends_radar_x_posts('live-YQ',a,'uncertain',null,null);
  if public.claim_trends_radar_x_posts('live-YQ',b)->>'state' <> 'uncertain' then raise exception 'Repeated uncertain payment'; end if;
  perform public.claim_trends_radar_x_posts('live-Yg',a);
  perform public.finish_trends_radar_x_posts('live-Yg',a,'retry',null,now()-interval '1 second');
  if public.claim_trends_radar_x_posts('live-Yg',b)->>'state' <> 'owner' then raise exception 'Recoverable rejected request stuck'; end if;
  begin
    perform posts from radar_internal.x_post_cache;
    raise exception 'Anonymous role could read entire cache';
  exception when insufficient_privilege then null;
  end;
end;
$test$;
rollback;
