-- A separate capability permits post-cache operations. The journal reader
-- credential alone cannot claim, inspect or complete a lookup.
create table radar_internal.x_cache_keys (
  token_hash bytea primary key check (octet_length(token_hash) = 32)
);
create table radar_internal.x_post_cache (
  topic text primary key check (length(topic) between 6 and 4096 and topic ~ '^live-[A-Za-z0-9_-]+$'),
  attempt uuid not null,
  state text not null check (state in ('pending','ready','retry','uncertain')),
  started_at timestamptz not null default clock_timestamp(),
  fetched_at timestamptz,
  retry_at timestamptz,
  posts jsonb
);
revoke all on radar_internal.x_cache_keys, radar_internal.x_post_cache from public, anon, authenticated;

create function radar_internal.check_x_cache_key()
returns void language plpgsql security invoker set search_path = '' as $$
declare
  token text := nullif(current_setting('request.headers',true),'')::jsonb->>'x-radar-x-cache-token';
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' or not exists (
    select 1 from radar_internal.x_cache_keys where token_hash=sha256(convert_to(token,'UTF8'))
  ) then raise exception using errcode='42501', message='Post cache access denied'; end if;
end;
$$;
revoke all on function radar_internal.check_x_cache_key() from public, anon, authenticated;

create function public.claim_trends_radar_x_posts(p_topic text, p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare entry radar_internal.x_post_cache%rowtype;
begin
  perform radar_internal.check_x_cache_key();
  insert into radar_internal.x_post_cache(topic,attempt,state) values(p_topic,p_attempt,'pending')
    on conflict(topic) do nothing;
  select * into strict entry from radar_internal.x_post_cache where topic=p_topic for update;
  if entry.state='retry' and entry.retry_at<=clock_timestamp() then
    update radar_internal.x_post_cache set attempt=p_attempt,state='pending',started_at=clock_timestamp(),retry_at=null
      where topic=p_topic;
    return jsonb_build_object('state','owner');
  end if;
  if entry.state='ready' then
    return jsonb_build_object('state','ready','posts',entry.posts,'fetchedAt',entry.fetched_at);
  end if;
  if entry.state='pending' and entry.attempt=p_attempt then return jsonb_build_object('state','owner'); end if;
  -- A dead worker might have already paid X. Retain its claim for operator
  -- review instead of releasing it automatically to another function instance.
  if entry.state='pending' and entry.started_at<clock_timestamp()-interval '1 minute' then
    return jsonb_build_object('state','uncertain');
  end if;
  return jsonb_build_object('state',entry.state);
end;
$$;

create function public.finish_trends_radar_x_posts(p_topic text,p_attempt uuid,p_outcome text,p_posts jsonb,p_retry_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare entry radar_internal.x_post_cache%rowtype;
begin
  perform radar_internal.check_x_cache_key();
  if p_outcome is null or p_outcome not in ('ready','retry','uncertain') then raise exception 'Invalid lookup outcome'; end if;
  if p_outcome='ready' then
    if p_posts is null or jsonb_typeof(p_posts) <> 'array' then raise exception 'Expected a post list'; end if;
    if jsonb_array_length(p_posts) > 10 then raise exception 'Too many posts'; end if;
  elsif p_posts is not null then raise exception 'Unexpected post data'; end if;
  if (p_outcome='retry') <> (p_retry_at is not null) then raise exception 'Invalid retry time'; end if;
  select * into strict entry from radar_internal.x_post_cache where topic=p_topic and attempt=p_attempt for update;
  if entry.state='pending' then
    update radar_internal.x_post_cache set state=p_outcome,posts=p_posts,
      fetched_at=case when p_outcome='ready' then clock_timestamp() end,retry_at=p_retry_at
      where topic=p_topic returning * into entry;
  end if;
  return jsonb_build_object('state',entry.state,'posts',entry.posts,'fetchedAt',entry.fetched_at);
end;
$$;
revoke all on function public.claim_trends_radar_x_posts(text,uuid) from public, anon, authenticated;
revoke all on function public.finish_trends_radar_x_posts(text,uuid,text,jsonb,timestamptz) from public, anon, authenticated;
grant execute on function public.claim_trends_radar_x_posts(text,uuid) to anon, service_role;
grant execute on function public.finish_trends_radar_x_posts(text,uuid,text,jsonb,timestamptz) to anon, service_role;
