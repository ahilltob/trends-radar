begin;
do $test$
declare
  reader text := replace(gen_random_uuid()::text,'-','') || 'testfixture';
  attempt uuid := gen_random_uuid();
  other_attempt uuid := gen_random_uuid();
  legacy_attempt uuid := gen_random_uuid();
  this_month date := date_trunc('month', now() at time zone 'UTC')::date;
  historical_month date := date '1910-01-01';
  prior_cost numeric;
  cap integer;
begin
  insert into radar_internal.reader_keys values (sha256(convert_to(reader,'UTF8')));
  perform pg_advisory_xact_lock(hashtext('trends-radar-ask-budget'), this_month - date '2000-01-01');
  prior_cost := radar_internal.ask_budget_used_micros(this_month);
  cap := ceil(prior_cost / 10000)::integer + 130;
  perform set_config('request.headers','{}',true);
  begin
    perform public.reserve_trends_radar_ask(attempt,cap,65);
    raise exception 'Reservation with no reader credential succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.settle_trends_radar_ask(attempt,0);
    raise exception 'Settlement with no reader credential succeeded';
  exception when insufficient_privilege then null; end;
  if has_table_privilege('anon','radar_internal.ask_budget_receipts','INSERT')
    or has_table_privilege('authenticated','radar_internal.ask_budget_receipts','UPDATE')
    or has_table_privilege('anon','radar_internal.ask_legacy_billing','INSERT')
    or has_function_privilege('anon','radar_internal.ask_budget_used_micros(date)','EXECUTE')
    or has_function_privilege('authenticated','public.settle_trends_radar_ask(uuid,bigint,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.reserve_trends_radar_ask(uuid,integer,integer)','EXECUTE')
    then raise exception 'Unintended direct access to Ask meter'; end if;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',reader)::text,true);
  if public.reserve_trends_radar_ask(attempt,cap,65) <> 'reserved' then raise exception 'First question refused'; end if;
  if public.reserve_trends_radar_ask(attempt,cap,65) <> 'duplicate' then raise exception 'Question granted twice'; end if;
  if public.reserve_trends_radar_ask(gen_random_uuid(),cap - 1,65) <> 'limit' then raise exception 'Exceeded cap by a cent'; end if;
  if public.reserve_trends_radar_ask(other_attempt,cap,65) <> 'reserved' then raise exception 'Last full reservation refused'; end if;
  if public.reserve_trends_radar_ask(gen_random_uuid(),cap,65) <> 'limit' then raise exception 'Spent past cap'; end if;
  begin
    perform public.reserve_trends_radar_ask(gen_random_uuid(),cap,-65);
    raise exception 'Negative charge granted';
  exception when invalid_parameter_value then null; end;
  if public.settle_trends_radar_ask(attempt,null,'{"state":"unknown"}') <> 'pending'
    then raise exception 'Uncertain usage was not recorded'; end if;
  if radar_internal.ask_budget_used_micros(this_month) <> prior_cost + 1300000
    then raise exception 'Unknown usage released a hold'; end if;
  if public.settle_trends_radar_ask(attempt,19875,'{"state":"measured"}') <> 'settled'
    then raise exception 'Could not settle measured usage'; end if;
  if public.settle_trends_radar_ask(attempt,19875) <> 'settled'
    or public.settle_trends_radar_ask(attempt,0) <> 'conflict'
    then raise exception 'Settlement is not idempotent'; end if;
  if public.settle_trends_radar_ask(other_attempt,0) <> 'settled'
    then raise exception 'Zero usage could not settle'; end if;
  if radar_internal.ask_budget_used_micros(this_month) <> prior_cost + 19875
    then raise exception 'Did not settle exact sub-cent usage or release unused hold'; end if;
  if public.reserve_trends_radar_ask(gen_random_uuid(),cap,65) <> 'reserved'
    then raise exception 'Returned allowance could not fund another question'; end if;
  if public.settle_trends_radar_ask(gen_random_uuid(),100) <> 'unavailable'
    then raise exception 'Unknown receipt accepted'; end if;

  insert into radar_internal.ask_budget_receipts(attempt,period,reserved_cents,reserved_at)
    values (legacy_attempt,historical_month,65,null);
  if public.settle_trends_radar_ask(legacy_attempt,0) <> 'unavailable'
    then raise exception 'App changed an unverified legacy hold'; end if;
  insert into radar_internal.ask_legacy_billing(period,receipt_count,cost_micros,billing_reference)
    values (historical_month,2,23456,'rollback-only fixture');
  if radar_internal.ask_budget_used_micros(historical_month) <> 650000
    then raise exception 'Legacy correction applied to mismatched receipts'; end if;
  insert into radar_internal.ask_budget_receipts(attempt,period,reserved_cents,reserved_at)
    values (gen_random_uuid(),historical_month,65,null);
  if radar_internal.ask_budget_used_micros(historical_month) <> 23456
    then raise exception 'Verified historic billing not used'; end if;
  other_attempt := gen_random_uuid();
  insert into radar_internal.ask_budget_receipts(attempt,period,reserved_cents)
    values (other_attempt,historical_month,65);
  if public.settle_trends_radar_ask(other_attempt,751234) <> 'settled'
    then raise exception 'Overage could not settle'; end if;
  if radar_internal.ask_budget_used_micros(historical_month) <> 23456 + 751234
    then raise exception 'Overage was not charged to the original period'; end if;
end;
$test$;
rollback;
