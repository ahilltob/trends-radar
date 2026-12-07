begin;
do $test$
declare
  reader text := replace(gen_random_uuid()::text,'-','') || 'testfixture';
  key_a text := encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex');
  key_b text := encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex');
  base jsonb := '{"claims":[{"kind":"likely_trigger","statement":"The council will vote on the proposal on Monday.","support":[{"sourceId":1,"quote":"Council will vote on the proposal on Monday."}]}],"researchContext":{"topic":"transit campaign","articles":[{"url":"https://city.example/news","title":"Council agenda","excerpt":"Council will vote on the proposal on Monday."}]}}';
  stronger jsonb;
  original_expiry timestamptz;
begin
  stronger := jsonb_set(base,'{claims}',(base->'claims') ||
    '[{"kind":"background","statement":"The proposal concerns public transit.","support":[{"sourceId":1,"quote":"public transit"}]}]'::jsonb);
  insert into radar_internal.reader_keys values (sha256(convert_to(reader,'UTF8')));
  perform pg_advisory_xact_lock(hashtext('trends-radar-ask-cache'),1);
  perform set_config('request.headers','{}',true);
  begin
    perform public.read_trends_radar_ask_cache(key_a);
    raise exception 'Cache read without reader credential';
  exception when insufficient_privilege then null; end;
  begin
    perform public.write_trends_radar_ask_cache(key_a,base,1);
    raise exception 'Cache write without reader credential';
  exception when insufficient_privilege then null; end;
  if has_table_privilege('anon','radar_internal.ask_verified_cache','SELECT')
    or has_table_privilege('anon','radar_internal.ask_verified_cache','INSERT')
    or has_function_privilege('authenticated','public.read_trends_radar_ask_cache(text)','EXECUTE')
    or has_function_privilege('authenticated','public.write_trends_radar_ask_cache(text,jsonb,integer)','EXECUTE')
    or not has_function_privilege('anon','public.read_trends_radar_ask_cache(text)','EXECUTE')
    or not has_function_privilege('anon','public.write_trends_radar_ask_cache(text,jsonb,integer)','EXECUTE')
    then raise exception 'Unintended access to verified Ask cache'; end if;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',reader)::text,true);
  begin
    perform public.read_trends_radar_ask_cache('arbitrary user prompt');
    raise exception 'Unscoped key accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_trends_radar_ask_cache(key_a,jsonb_set(base,'{claims,0,kind}','"background"'),1);
    raise exception 'Partial answer accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_trends_radar_ask_cache(key_a,jsonb_set(base,'{researchContext,topic}',to_jsonb(repeat('x',32768))),1);
    raise exception 'Oversized answer accepted';
  exception when invalid_parameter_value then null; end;
  if public.write_trends_radar_ask_cache(key_a,base,20) is distinct from base
    or public.read_trends_radar_ask_cache(key_b) is not null
    then raise exception 'Cache scope or initial write failed'; end if;
  select expires_at into original_expiry from radar_internal.ask_verified_cache where cache_key=key_a;
  if original_expiry < clock_timestamp() + interval '29 minutes'
    or original_expiry > clock_timestamp() + interval '30 minutes' then raise exception 'Incorrect cache TTL'; end if;
  if public.write_trends_radar_ask_cache(key_a,stronger,21) is distinct from stronger
    then raise exception 'Stronger research did not win'; end if;
  if public.write_trends_radar_ask_cache(key_a,base,21) is distinct from stronger
    or public.write_trends_radar_ask_cache(key_a,base,19) is distinct from stronger
    then raise exception 'Equal or weaker result displaced the winner'; end if;
  if public.read_trends_radar_ask_cache(key_a) is distinct from stronger
    or (select expires_at from radar_internal.ask_verified_cache where cache_key=key_a) <> original_expiry
    then raise exception 'Cache hit or upgrade extended the TTL'; end if;

  update radar_internal.ask_verified_cache set expires_at=statement_timestamp()-interval '1 second' where cache_key=key_a;
  if public.read_trends_radar_ask_cache(key_a) is not null then raise exception 'Expired research returned'; end if;
  if public.write_trends_radar_ask_cache(key_a,base,1) is distinct from base
    then raise exception 'Expired winner prevented a fresh answer'; end if;
  insert into radar_internal.ask_verified_cache(cache_key,payload,quality,expires_at)
    select encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex'),base,1,clock_timestamp()+interval '10 minutes'
    from generate_series(1,(select 1024 - count(*)::integer from radar_internal.ask_verified_cache));
  perform public.write_trends_radar_ask_cache(key_b,stronger,21);
  if (select count(*) from radar_internal.ask_verified_cache) <> 1024
    or public.read_trends_radar_ask_cache(key_b) is distinct from stronger then raise exception 'Cache bound failed'; end if;
end;
$test$;
rollback;
