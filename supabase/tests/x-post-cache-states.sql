begin;
select set_config('radar.test_post_token',
  translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_'),true) is not null;
insert into radar_internal.x_cache_keys values(sha256(convert_to(current_setting('radar.test_post_token'),'UTF8')));
insert into radar_internal.x_post_cache(topic,attempt,state,started_at,retry_at,fetched_at,posts)
select 'live-'||current_setting('radar.test_post_token')||'-'||name, gen_random_uuid(),state,
  now()-age, case when state='retry' then now()+interval '3 minutes' end,
  case when state='ready' then now() end, case when state='ready' then '[]'::jsonb end
from (values ('fresh','pending',interval '1 second'),('abandoned','pending',interval '2 minutes'),
  ('unknown','uncertain',interval '1 hour'),('cooldown','retry',interval '1 minute'),
  ('empty','ready',interval '1 second')) f(name,state,age);
set local role anon;
do $test$
declare
  key text:='live-'||current_setting('radar.test_post_token')||'-';
  fresh text:=key||'fresh'; abandoned text:=key||'abandoned'; unknown text:=key||'unknown';
  cooldown text:=key||'cooldown'; empty_key text:=key||'empty'; result jsonb;
begin
  perform set_config('request.headers','{}',true);
  begin
    perform public.read_trends_radar_saved_x_posts(array[fresh,abandoned,unknown]);
    raise exception 'Unexpected access to private post lookup states';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.headers',jsonb_build_object('x-radar-x-cache-token',
    current_setting('radar.test_post_token'))::text,true);
  result:=public.read_trends_radar_saved_x_posts(array[fresh,abandoned,unknown]);
  if result is distinct from jsonb_build_object(
    fresh,jsonb_build_object('state','pending','retryAt',null),
    abandoned,jsonb_build_object('state','uncertain','retryAt',null),
    unknown,jsonb_build_object('state','uncertain','retryAt',null)) then
    raise exception 'Private lookup status was missing or exposed extra fields';
  end if;
  result:=public.read_trends_radar_saved_x_posts(array[cooldown,empty_key,key||'missing']);
  if result is distinct from jsonb_build_object(
    cooldown,jsonb_build_object('state','retry','retryAt',now()+interval '3 minutes'),
    empty_key,jsonb_build_object('posts','[]'::jsonb,'fetchedAt',now())) then
    raise exception 'Wrong retry time, ready result, or missing-key handling';
  end if;
  if public.read_trends_radar_saved_x_posts(array[fresh,abandoned,unknown,cooldown]) <> '{}'::jsonb then
    raise exception 'Accepted an oversized lookup';
  end if;
end;
$test$;
rollback;
