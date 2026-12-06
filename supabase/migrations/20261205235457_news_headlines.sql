-- The news schedule and its metadata are independent of the Google/X journal.
-- Applying this migration does not start a job or contact a publisher.
create table radar_internal.news_schedule (
  singleton boolean primary key default true check (singleton),
  project_url text not null,
  enabled boolean not null,
  claimed_slot timestamptz,
  finished_slot timestamptz
);
create table radar_internal.news_outlet_status (
  outlet_id text primary key,
  last_attempt_at timestamptz not null,
  last_success_at timestamptz,
  error text
);
create table radar_internal.news_headlines (
  id text primary key,
  outlet_id text not null,
  title text not null,
  author text,
  url text not null,
  published_at timestamptz,
  first_seen_at timestamptz not null
);
-- A publisher may continue serving an undated article after its display
-- window. Retain only its opaque digest so another poll cannot resurrect it.
create table radar_internal.expired_news_ids (id text primary key);
create index news_headlines_by_time on radar_internal.news_headlines
  (coalesce(published_at,first_seen_at) desc, id);
alter table radar_internal.news_schedule enable row level security;
alter table radar_internal.news_outlet_status enable row level security;
alter table radar_internal.news_headlines enable row level security;
alter table radar_internal.expired_news_ids enable row level security;
revoke all on radar_internal.news_schedule, radar_internal.news_outlet_status, radar_internal.news_headlines, radar_internal.expired_news_ids
  from public, anon, authenticated, service_role;

create function public.claim_trends_radar_news(p_token text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  token text;
  slot timestamptz := date_bin(interval '15 minutes',now(),timestamptz '2000-01-01 00:00:00+00');
begin
  select decrypted_secret into token from vault.decrypted_secrets where name='trends_radar_cron_token';
  if token is null or p_token is distinct from token then
    raise exception using errcode='42501',message='Scheduler authorization required';
  end if;
  update radar_internal.news_schedule set claimed_slot=slot
    where enabled and (claimed_slot is null or claimed_slot<slot);
  if found then return slot; end if;
  return null;
end;
$$;

create function public.finish_trends_radar_news(p_slot timestamptz,p_outlets jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  article jsonb;
  outlet text;
  observed timestamptz;
  issue text;
  url text;
  title text;
  author text;
  published timestamptz;
  article_id text;
  cutoff timestamptz := now()-interval '7 days';
begin
  update radar_internal.news_schedule set finished_slot=p_slot
    where enabled and claimed_slot=p_slot and finished_slot is distinct from p_slot;
  if not found then return; end if;
  if jsonb_typeof(p_outlets) is distinct from 'array' or jsonb_array_length(p_outlets) not between 1 and 12 then
    raise exception using errcode='22023',message='Invalid outlet results';
  end if;
  with expired as (
    delete from radar_internal.news_headlines where outlet_id='abc-news'
      and least(first_seen_at,coalesce(published_at,first_seen_at))<=cutoff returning id
  ) insert into radar_internal.expired_news_ids select id from expired on conflict do nothing;
  for result in select value from jsonb_array_elements(p_outlets) loop
    outlet := result->>'outletId';
    observed := (result->>'observedAt')::timestamptz;
    issue := nullif(left(result->>'error',240),'');
    if outlet is null or outlet !~ '^[a-z0-9][a-z0-9_-]{0,39}$' or observed is null
      or not isfinite(observed) then
      raise exception using errcode='22023',message='Invalid outlet observation';
    end if;
    insert into radar_internal.news_outlet_status(outlet_id,last_attempt_at,last_success_at,error)
      values(outlet,observed,case when issue is null then observed end,issue)
      on conflict (outlet_id) do update set last_attempt_at=excluded.last_attempt_at,
        last_success_at=coalesce(excluded.last_success_at,news_outlet_status.last_success_at),error=excluded.error;
    if issue is not null then continue; end if;
    if jsonb_typeof(result->'headlines') is distinct from 'array' or jsonb_array_length(result->'headlines')>100 then
      raise exception using errcode='22023',message='Invalid headlines';
    end if;
    for article in select value from jsonb_array_elements(result->'headlines') loop
      url := article->>'url';
      title := article->>'title';
      author := nullif(trim(left(article->>'author',600)),'');
      published := (article->>'publishedAt')::timestamptz;
      if url is null or length(url)>4096 or url !~ '^https?://' or title is null or length(trim(title)) not between 1 and 2048 then
        raise exception using errcode='22023',message='Invalid headline metadata';
      end if;
      article_id := encode(sha256(convert_to(outlet || chr(10) || url,'UTF8')),'hex');
      if outlet='abc-news' then
        if least(observed,coalesce(published,observed))<=cutoff then
          insert into radar_internal.expired_news_ids values(article_id) on conflict do nothing;
          delete from radar_internal.news_headlines h where h.id=article_id;
          continue;
        end if;
        if exists(select 1 from radar_internal.expired_news_ids e where e.id=article_id) then continue; end if;
      end if;
      -- Retain the first headline actually observed for this canonical article.
      -- Repeated polls and later edits cannot move its first-sighting time.
      insert into radar_internal.news_headlines as h(id,outlet_id,title,author,url,published_at,first_seen_at)
        values(article_id,outlet,title,author,url,published,observed)
        on conflict(id) do update set author=excluded.author where h.author is null and excluded.author is not null;
    end loop;
  end loop;
end;
$$;

create function public.read_trends_radar_news(p_from timestamptz,p_to timestamptz)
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
  select coalesce(jsonb_agg(jsonb_build_object('outletId',outlet_id,'lastAttemptAt',last_attempt_at,
      'lastSuccessAt',last_success_at,'error',error) order by outlet_id),'[]'::jsonb)
    into health from radar_internal.news_outlet_status;
  return jsonb_build_object('headlines',headlines,'status',health,'truncated',truncated);
end;
$$;

revoke all on function public.claim_trends_radar_news(text), public.finish_trends_radar_news(timestamptz,jsonb),
  public.read_trends_radar_news(timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.claim_trends_radar_news(text), public.finish_trends_radar_news(timestamptz,jsonb) to service_role;
grant execute on function public.read_trends_radar_news(timestamptz,timestamptz) to anon,service_role;

create function radar_internal.enqueue_news()
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  endpoint text;
  token text;
begin
  select project_url || '/functions/v1/radar-news' into endpoint from radar_internal.news_schedule where enabled;
  if endpoint is null then return null; end if;
  select decrypted_secret into strict token from vault.decrypted_secrets where name='trends_radar_cron_token';
  return net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','x-radar-cron',token),
    body:='{}'::jsonb,timeout_milliseconds:=60000);
end;
$$;

create function radar_internal.start_news_collection(p_project_url text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_project_url is null or p_project_url !~ '^https://[a-z0-9-]+\.supabase\.co$' then
    raise exception 'Use the Supabase project URL without a trailing slash';
  end if;
  if not exists(select 1 from vault.decrypted_secrets where name='trends_radar_cron_token') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),
      'trends_radar_cron_token','Authorizes scheduled collection');
  end if;
  insert into radar_internal.news_schedule(project_url,enabled) values(p_project_url,true)
    on conflict(singleton) do update set project_url=excluded.project_url,enabled=true;
  perform cron.schedule('trends-radar-news','*/15 * * * *','select radar_internal.enqueue_news()');
  perform radar_internal.enqueue_news();
end;
$$;

create function radar_internal.stop_news_collection()
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update radar_internal.news_schedule set enabled=false;
  perform cron.unschedule(jobid) from cron.job where jobname='trends-radar-news';
end;
$$;
revoke all on function radar_internal.enqueue_news(), radar_internal.start_news_collection(text),
  radar_internal.stop_news_collection() from public,anon,authenticated,service_role;
