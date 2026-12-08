begin;
select set_config('radar.test_post_base',(coalesce(max(seq),0)+1000000)::text,true) is not null
  from public.trends_radar_events;
select set_config('radar.test_post_token',
  translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_'),true) is not null;
insert into radar_internal.x_cache_keys values(sha256(convert_to(current_setting('radar.test_post_token'),'UTF8')));
insert into public.trends_radar_events(seq,event_key,payload) overriding system value
select current_setting('radar.test_post_base')::bigint+i,'x-episode-fixture-'||i,
  jsonb_build_object('type','feed','source','x','locationId',place,'time',stamp)||body::jsonb
from (values
  (1,'__episode','2026-01-01T00:00:00.000Z','{"rows":[{"title":"#TestTag"}]}'),
  (2,'__episode','2026-01-01T01:00:00.000Z','{"error":"unavailable"}'),
  (3,'__episode','2026-01-01T02:00:00.000Z','{"rows":[{"title":"Test Tag"}]}'),
  (4,'__episode','2026-01-01T03:00:00.000Z','{"rows":[{"title":"#TestTag"}]}'),
  (5,'__other',  '2026-01-01T04:00:00.000Z','{"rows":[{"title":"Test Tag"}]}')
) v(i,place,stamp,body);
set local role anon;
do $test$
declare result jsonb; names text[]:=array['#TestTag','Test Tag']; key text:='live-episode_testlookup'; owner uuid:=gen_random_uuid();
begin
  perform set_config('request.headers','{}',true);
  begin
    perform public.resolve_trends_radar_x_post_episode(names,'__episode','2026-01-01T03:00Z',true);
    raise exception 'Missing episode reader permission';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.read_trends_radar_saved_x_posts(array[key]);
    raise exception 'Missing cache reader permission';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.headers',jsonb_build_object('x-radar-x-cache-token',
    current_setting('radar.test_post_token'))::text,true);
  result:=public.resolve_trends_radar_x_post_episode(names,'__episode','2026-01-01T03:00Z',true);
  if result is distinct from jsonb_build_object('title','#TestTag','locationId','__episode',
    'runStartedAt','2026-01-01T02:00:00.000Z','observedAt','2026-01-01T03:00:00.000Z','current',true)
    then raise exception 'Wrong episode or wrong selected location: %',result; end if;
  if public.resolve_trends_radar_x_post_episode(names,'__episode','2026-01-01T02:01Z',true) is not null
    then raise exception 'Arbitrary timestamp authorized an episode'; end if;
  result:=public.resolve_trends_radar_x_post_episode(names,'__episode','2026-01-01T02:01Z',false);
  if (result->>'current')::boolean is distinct from false or result->>'title' is distinct from 'Test Tag'
    then raise exception 'Replay leaked a later poll'; end if;
  if public.read_trends_radar_saved_x_posts(array[key]) <> '{}'::jsonb then raise exception 'Expected empty cache'; end if;
  if public.claim_trends_radar_x_posts(key,owner)->>'state' is distinct from 'owner'
    then raise exception 'Reading a missing batch created a claim'; end if;
  perform public.finish_trends_radar_x_posts(key,owner,'ready','[]',null);
  if public.read_trends_radar_saved_x_posts(array[key])->key->'posts' is distinct from '[]'::jsonb
    then raise exception 'Saved empty not readable'; end if;
end;
$test$;
rollback;
