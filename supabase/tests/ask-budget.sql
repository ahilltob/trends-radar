begin;
do $test$
declare
  reader text := replace(gen_random_uuid()::text,'-','') || 'testfixture';
  attempt uuid := gen_random_uuid();
  this_month date := date_trunc('month', now() at time zone 'UTC')::date;
  cap integer;
begin
  insert into radar_internal.reader_keys values (sha256(convert_to(reader,'UTF8')));
  insert into radar_internal.ask_budget_receipts values (gen_random_uuid(),this_month - 1,6500);
  select coalesce(sum(reserved_cents),0) + 130 into cap
    from radar_internal.ask_budget_receipts where period = this_month;
  perform set_config('request.headers','{}',true);
  begin
    perform public.reserve_trends_radar_ask(attempt,cap,65);
    raise exception 'Reservation with no reader credential succeeded';
  exception when insufficient_privilege then null; end;
  if has_table_privilege('anon','radar_internal.ask_budget_receipts','INSERT')
    or has_table_privilege('authenticated','radar_internal.ask_budget_receipts','UPDATE')
    or has_function_privilege('authenticated','public.reserve_trends_radar_ask(uuid,integer,integer)','EXECUTE')
    then raise exception 'Unintended direct access to Ask meter'; end if;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',reader)::text,true);
  if public.reserve_trends_radar_ask(attempt,cap,65) <> 'reserved' then raise exception 'First question refused'; end if;
  if public.reserve_trends_radar_ask(attempt,cap,65) <> 'duplicate' then raise exception 'Question granted twice'; end if;
  if public.reserve_trends_radar_ask(gen_random_uuid(),cap - 1,65) <> 'limit' then raise exception 'Exceeded cap by a cent'; end if;
  if public.reserve_trends_radar_ask(gen_random_uuid(),cap,65) <> 'reserved' then raise exception 'Last full reservation refused'; end if;
  if public.reserve_trends_radar_ask(gen_random_uuid(),cap,65) <> 'limit' then raise exception 'Spent past cap'; end if;
  begin
    perform public.reserve_trends_radar_ask(gen_random_uuid(),cap,-65);
    raise exception 'Negative charge granted';
  exception when invalid_parameter_value then null; end;
end;
$test$;
rollback;
