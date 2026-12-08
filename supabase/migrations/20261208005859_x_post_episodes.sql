-- Resolve an actual occurrence before issuing a paid search. Distinct spellings
-- come from the saved X title reader and are canonicalized by the same JS code
-- used for map topic IDs. Failed/empty/absent polls break a continuous run.
create index trends_radar_x_episode_polls_idx on public.trends_radar_events
  ((payload->>'locationId'), ((payload->>'time') collate "C") desc, seq desc)
  where payload->>'type'='feed' and payload->>'source'='x';

create function public.resolve_trends_radar_x_post_episode(
  p_titles text[], p_location text, p_until timestamptz, p_exact boolean
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  anchor record;
  started text;
  current_poll boolean;
begin
  perform radar_internal.check_x_cache_key();
  if p_until is null or p_exact is null or cardinality(p_titles) not between 1 and 512 then return null; end if;
  with polls as (
    select e.seq,e.payload->>'locationId' as location, e.payload->>'time' as stamp,
      (select r->>'title' from jsonb_array_elements(e.payload->'rows') r
       where r->>'title'=any(p_titles) limit 1) as title
    from public.trends_radar_events e
    where e.payload->>'type'='feed' and e.payload->>'source'='x'
      and coalesce(e.payload->>'error','')='' and jsonb_typeof(e.payload->'rows')='array'
      and (p_location is null or e.payload->>'locationId'=p_location)
      and (e.payload->>'time')::timestamptz <= p_until
      and (not p_exact or (e.payload->>'time')::timestamptz=p_until)
  ) select * into anchor from polls where title is not null order by stamp collate "C" desc,seq desc limit 1;
  if not found then return null; end if;

  with history as (
    select e.seq,e.payload->>'time' as stamp,coalesce(e.payload->>'error','')='' and exists (
      select from jsonb_array_elements(case when jsonb_typeof(e.payload->'rows')='array'
        then e.payload->'rows' else '[]'::jsonb end) r where r->>'title'=any(p_titles)
    ) as mentioned
    from public.trends_radar_events e
    where e.payload->>'type'='feed' and e.payload->>'source'='x' and e.payload->>'locationId'=anchor.location
      and ((e.payload->>'time') collate "C", e.seq)<=(anchor.stamp,anchor.seq)
  ), prior_gap as (
    select * from history where not mentioned order by stamp collate "C" desc,seq desc limit 1
  ) select min(h.stamp collate "C") into started from history h
    where h.mentioned and not exists (select from prior_gap g where (g.stamp collate "C",g.seq)>=(h.stamp,h.seq));

  select not exists (
    select from public.trends_radar_events e
    where e.payload->>'type'='feed' and e.payload->>'source'='x' and e.payload->>'locationId'=anchor.location
      and ((e.payload->>'time') collate "C",e.seq)>(anchor.stamp,anchor.seq)
  ) into current_poll;
  return jsonb_build_object('title',anchor.title,'locationId',anchor.location,'observedAt',anchor.stamp,
    'runStartedAt',started,'current',current_poll);
end;
$$;

-- Reads never create/renew a claim, including during replay or with paid reads disabled.
create function public.read_trends_radar_saved_x_posts(p_keys text[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform radar_internal.check_x_cache_key();
  if cardinality(p_keys) not between 1 and 2 then return '{}'::jsonb; end if;
  select coalesce(jsonb_object_agg(topic,jsonb_build_object('posts',posts,'fetchedAt',fetched_at)), '{}'::jsonb)
    into result from radar_internal.x_post_cache where topic=any(p_keys) and state='ready';
  return result;
end;
$$;
revoke all on function public.resolve_trends_radar_x_post_episode(text[],text,timestamptz,boolean),
  public.read_trends_radar_saved_x_posts(text[]) from public,anon,authenticated,service_role;
grant execute on function public.resolve_trends_radar_x_post_episode(text[],text,timestamptz,boolean),
  public.read_trends_radar_saved_x_posts(text[]) to anon,service_role;
