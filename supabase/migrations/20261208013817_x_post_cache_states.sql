-- A new search strategy must respect a pending or uncertain paid lookup from
-- an older strategy. Inspect all three candidate keys without claiming them.
create or replace function public.read_trends_radar_saved_x_posts(p_keys text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform radar_internal.check_x_cache_key();
  if coalesce(cardinality(p_keys),0) not between 1 and 3 then return '{}'::jsonb; end if;
  select coalesce(jsonb_object_agg(topic, case when state='ready' then
      jsonb_build_object('posts',posts,'fetchedAt',fetched_at)
    else
      jsonb_build_object('state',case when state='pending' and started_at < statement_timestamp()-interval '1 minute'
        then 'uncertain' else state end,'retryAt',retry_at)
    end), '{}'::jsonb)
    into result from radar_internal.x_post_cache where topic=any(p_keys);
  return result;
end;
$$;
