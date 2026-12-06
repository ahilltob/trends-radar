begin;
do $test$
declare
  reader text := translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_');
  payload_digest text := repeat('a',64);
  ticket text;
begin
  insert into radar_internal.reader_keys values(sha256(convert_to(reader,'UTF8')));
  if has_function_privilege('anon','public.issue_trends_radar_model_grant(text)','execute')
      or has_function_privilege('anon','public.authorize_trends_radar_match(text)','execute') then
    raise exception 'Unexpected worker permission'; end if;
  begin
    perform public.authorize_trends_radar_match(repeat('a',64));
    raise exception 'Scheduler accepted an unknown token';
  exception when insufficient_privilege then null; end;
  ticket:=public.issue_trends_radar_model_grant(payload_digest);
  perform set_config('request.headers','{}',true);
  begin
    perform public.consume_trends_radar_model_grant(ticket,payload_digest);
    raise exception 'Model grant accepted without a reader token';
  exception when insufficient_privilege then null; end;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',reader)::text,true);
  if public.consume_trends_radar_model_grant(ticket,repeat('b',64)) then raise exception 'Accepted a changed body'; end if;
  if not public.consume_trends_radar_model_grant(ticket,payload_digest) then raise exception 'Rejected valid grant'; end if;
  if public.consume_trends_radar_model_grant(ticket,payload_digest) then raise exception 'Accepted a replay'; end if;
  ticket:=public.issue_trends_radar_model_grant(payload_digest);
  update radar_internal.match_model_grants set expires_at=now()-interval '1 minute' where token_hash=sha256(convert_to(ticket,'UTF8'));
  if public.consume_trends_radar_model_grant(ticket,payload_digest) then raise exception 'Accepted an expired grant'; end if;
end;
$test$;
rollback;
