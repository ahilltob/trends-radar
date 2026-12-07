-- A null reserved_at identifies the receipts issued before usage was recorded.
-- Those historical rows retain their holds until attributable billing is available.
alter table radar_internal.ask_budget_receipts
  add column reserved_at timestamptz,
  add column settled_at timestamptz,
  add column cost_micros bigint check (cost_micros >= 0),
  add column usage_receipt jsonb,
  add check ((settled_at is null) = (cost_micros is null));
alter table radar_internal.ask_budget_receipts
  alter column reserved_at set default statement_timestamp();

-- Only an operator with verified billing for the complete legacy group can
-- insert a correction. Store a reference to the evidence and preserve each hold.
create table radar_internal.ask_legacy_billing (
  period date primary key,
  receipt_count integer not null check (receipt_count > 0),
  cost_micros bigint not null check (cost_micros >= 0),
  billing_reference text not null check (length(trim(billing_reference)) > 0),
  recorded_at timestamptz not null default statement_timestamp()
);
alter table radar_internal.ask_legacy_billing enable row level security;
revoke all on radar_internal.ask_legacy_billing from public, anon, authenticated, service_role;

create function radar_internal.ask_budget_used_micros(p_period date)
returns numeric language sql stable security invoker set search_path = '' as $$
  with receipts as (
    select count(*) filter (where reserved_at is null) as legacy_count,
      coalesce(sum(reserved_cents::bigint * 10000) filter (where reserved_at is null), 0) as legacy_holds,
      coalesce(sum(coalesce(cost_micros, reserved_cents::bigint * 10000))
        filter (where reserved_at is not null), 0) as current_usage
    from radar_internal.ask_budget_receipts where period = p_period
  )
  select receipts.current_usage + coalesce(billing.cost_micros, receipts.legacy_holds)
  from receipts left join radar_internal.ask_legacy_billing billing
    on billing.period = p_period and billing.receipt_count = receipts.legacy_count
$$;
revoke all on function radar_internal.ask_budget_used_micros(date) from public, anon, authenticated, service_role;

create function radar_internal.check_ask_budget_access()
returns void language plpgsql stable security invoker set search_path = '' as $$
declare
  reader text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-radar-read-token';
begin
  if reader is null or reader !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys where token_hash = sha256(convert_to(reader,'UTF8'))
  ) then raise exception using errcode='42501', message='Ask budget access denied'; end if;
end;
$$;
revoke all on function radar_internal.check_ask_budget_access() from public, anon, authenticated, service_role;

create or replace function public.reserve_trends_radar_ask(p_attempt uuid, p_monthly_cents integer, p_question_cents integer)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  this_month date := date_trunc('month', statement_timestamp() at time zone 'UTC')::date;
begin
  perform radar_internal.check_ask_budget_access();
  if p_attempt is null or p_monthly_cents is null or p_monthly_cents <= 0
     or p_question_cents is distinct from 65 then
    raise exception using errcode='22023', message='Invalid Ask budget reservation';
  end if;
  perform pg_advisory_xact_lock(hashtext('trends-radar-ask-budget'), this_month - date '2000-01-01');
  if radar_internal.ask_budget_used_micros(this_month) + p_question_cents::bigint * 10000
      > p_monthly_cents::bigint * 10000 then return 'limit'; end if;
  insert into radar_internal.ask_budget_receipts(attempt,period,reserved_cents)
    values(p_attempt,this_month,p_question_cents) on conflict (attempt) do nothing;
  if not found then return 'duplicate'; end if;
  return 'reserved';
end;
$$;

create function public.settle_trends_radar_ask(p_attempt uuid, p_cost_micros bigint, p_receipt jsonb default '{}'::jsonb)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  original_month date;
  previous_cost bigint;
begin
  perform radar_internal.check_ask_budget_access();
  if p_attempt is null or p_cost_micros < 0 or jsonb_typeof(p_receipt) is distinct from 'object'
      or octet_length(p_receipt::text) > 16384 then
    raise exception using errcode='22023', message='Invalid Ask budget settlement';
  end if;
  select period into original_month from radar_internal.ask_budget_receipts
    where attempt = p_attempt and reserved_at is not null;
  if not found then return 'unavailable'; end if;

  -- Both operations lock the original reservation month, even after UTC midnight.
  perform pg_advisory_xact_lock(hashtext('trends-radar-ask-budget'), original_month - date '2000-01-01');
  select cost_micros into previous_cost from radar_internal.ask_budget_receipts where attempt = p_attempt for update;
  if previous_cost is not null then
    if p_cost_micros is null or p_cost_micros = previous_cost then return 'settled'; end if;
    return 'conflict';
  end if;
  update radar_internal.ask_budget_receipts
    set cost_micros = p_cost_micros,
        settled_at = case when p_cost_micros is not null then statement_timestamp() end,
        usage_receipt = coalesce(nullif(p_receipt, '{}'::jsonb), usage_receipt)
    where attempt = p_attempt;
  if p_cost_micros is null then return 'pending'; end if;
  return 'settled';
end;
$$;
revoke all on function public.settle_trends_radar_ask(uuid,bigint,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.settle_trends_radar_ask(uuid,bigint,jsonb) to anon;
