-- Only the collector reads this cache. Restrict lookups to the current feed
-- batch and use the same primary key as the writer.
create function public.lookup_trends_radar_publications(p_outlet text,p_urls text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
begin
  if p_outlet is distinct from 'ctv-news' or p_urls is null or cardinality(p_urls)>100 then
    raise exception using errcode='22023',message='Invalid publication lookup';
  end if;
  select coalesce(jsonb_object_agg(h.url,h.published_at),'{}'::jsonb) into result
    from unnest(p_urls) as input(url)
    join radar_internal.news_headlines h on h.id=encode(sha256(convert_to(p_outlet || chr(10) || input.url,'UTF8')),'hex')
    where h.outlet_id=p_outlet and h.url=input.url and h.published_at is not null;
  return result;
end;
$$;
revoke all on function public.lookup_trends_radar_publications(text,text[]) from public,anon,authenticated;
grant execute on function public.lookup_trends_radar_publications(text,text[]) to service_role;

create or replace function public.finish_trends_radar_news(p_slot timestamptz,p_outlets jsonb)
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
        on conflict(id) do update set
          author=coalesce(h.author,excluded.author),
          published_at=case when excluded.outlet_id='ctv-news' then coalesce(h.published_at,excluded.published_at)
            else h.published_at end
        where (h.author is null and excluded.author is not null)
          or (excluded.outlet_id='ctv-news' and h.published_at is null and excluded.published_at is not null);
    end loop;
  end loop;
end;
$$;
