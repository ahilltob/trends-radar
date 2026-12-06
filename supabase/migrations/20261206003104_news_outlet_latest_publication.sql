-- Index the newest dated publication per newsroom independently of the requested day.
create index news_headlines_by_outlet_publication on radar_internal.news_headlines
  (outlet_id,published_at desc,id) where published_at is not null;

create or replace function public.read_trends_radar_news(p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-radar-read-token';
  headlines jsonb;
  truncated boolean;
  health jsonb;
begin
  if current_setting('role',true) is distinct from 'service_role' and (token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.reader_keys k where k.token_hash=sha256(convert_to(token,'UTF8'))
  )) then raise exception using errcode='42501',message='News reader authorization required'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
     or p_to<=p_from or p_to-p_from>interval '7 days' then
    raise exception using errcode='22023',message='Invalid news time range';
  end if;
  with windowed as (
    select h.*,coalesce(h.published_at,h.first_seen_at) as shown
    from radar_internal.news_headlines h
    where coalesce(h.published_at,h.first_seen_at)>=p_from and coalesce(h.published_at,h.first_seen_at)<p_to
      and (h.outlet_id<>'abc-news' or least(h.first_seen_at,coalesce(h.published_at,h.first_seen_at))>now()-interval '7 days')
    order by shown desc,h.id limit 2001
  ), numbered as (select w.*,row_number() over (order by w.shown desc,w.id) n from windowed w)
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'outletId',outlet_id,'title',title,'author',author,'url',url,
      'publishedAt',published_at,'firstSeenAt',first_seen_at) order by n) filter (where n<=2000),'[]'::jsonb),
      count(*)>2000 into headlines,truncated from numbered;
  select coalesce(jsonb_agg(jsonb_build_object(
      'outletId',s.outlet_id,'lastAttemptAt',s.last_attempt_at,'lastSuccessAt',s.last_success_at,
      'error',s.error,'latestPublishedAt',latest.published_at,
      'latestHeadline',case when latest.id is not null then jsonb_build_object(
        'id',latest.id,'outletId',s.outlet_id,'title',latest.title,'url',latest.url,'author',latest.author,
        'publishedAt',latest.published_at,'firstSeenAt',latest.first_seen_at) end
    ) order by s.outlet_id),'[]'::jsonb) into health
    from radar_internal.news_outlet_status s left join lateral (
      select h.* from radar_internal.news_headlines h
      where h.outlet_id=s.outlet_id and h.published_at<=now()
        and (h.outlet_id<>'abc-news' or least(h.first_seen_at,h.published_at)>now()-interval '7 days')
      order by h.published_at desc,h.id limit 1
    ) latest on true;
  return jsonb_build_object('headlines',headlines,'status',health,'truncated',truncated);
end;
$$;
