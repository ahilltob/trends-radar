-- One receipt per paid question. There is no refund on uncertain provider
-- outcomes. Only a positive server-side limit can authorize the model caller.
create table radar_internal.ask_budget_receipts (
  attempt uuid primary key,
  period date not null,
  reserved_cents integer not null check (reserved_cents > 0)
);
create index ask_budget_receipts_month on radar_internal.ask_budget_receipts(period);
alter table radar_internal.ask_budget_receipts enable row level security;
revoke all on radar_internal.ask_budget_receipts from public, anon, authenticated, service_role;

create function public.reserve_trends_radar_ask(p_attempt uuid, p_monthly_cents integer, p_question_cents integer)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  reader text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-radar-read-token';
  this_month date := date_trunc('month', statement_timestamp() at time zone 'UTC')::date;
  reserved bigint;
begin
  if reader is null or reader !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys where token_hash = sha256(convert_to(reader,'UTF8'))
  ) then raise exception using errcode='42501', message='Ask budget reservation denied'; end if;
  if p_attempt is null or p_monthly_cents is null or p_monthly_cents <= 0
     or p_question_cents is distinct from 65 then
    raise exception using errcode='22023', message='Invalid Ask budget reservation';
  end if;

  -- Every Vercel instance uses the same lock and database UTC month. Check and
  -- insert in one transaction, including when the month has no receipts yet.
  perform pg_advisory_xact_lock(hashtext('trends-radar-ask-budget'), this_month - date '2000-01-01');
  select coalesce(sum(reserved_cents),0) into reserved
    from radar_internal.ask_budget_receipts where period = this_month;
  if reserved + p_question_cents > p_monthly_cents then return 'limit'; end if;
  insert into radar_internal.ask_budget_receipts(attempt,period,reserved_cents)
    values(p_attempt,this_month,p_question_cents) on conflict (attempt) do nothing;
  if not found then return 'duplicate'; end if;
  return 'reserved';
end;
$$;
revoke all on function public.reserve_trends_radar_ask(uuid,integer,integer) from public, anon, authenticated, service_role;
grant execute on function public.reserve_trends_radar_ask(uuid,integer,integer) to anon;
