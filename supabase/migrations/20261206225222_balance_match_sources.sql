-- Give each nonempty queue a turn even while Google refreshes more often than X.
create or replace function public.claim_trends_radar_match_embeddings(p_lease uuid,p_limit integer,p_model text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; model_name text;
begin
  if p_lease is null or p_limit is null or p_limit not between 1 and 256 or
     p_model is null or length(trim(p_model)) not between 1 and 150 then raise exception 'Invalid embedding claim'; end if;
  update radar_internal.match_cursor set embedding_model=coalesce(embedding_model,p_model)
    where singleton and (embedding_model is null or embedding_model=p_model) returning embedding_model into model_name;
  if not found then raise exception 'Embedding model differs from the stored vectors'; end if;
  with ranked as (
    select d.id,row_number() over(partition by coalesce(d.source,'news') order by
      case when mod(floor(extract(epoch from now())/60)::bigint,4)=0 then d.added_at end,
      d.activity_at desc,d.id) as ord
    from radar_internal.match_documents d where d.embedding is null and d.expires_at>now()
      and (d.embed_until is null or d.embed_until<now())
  ), picked as (
    select d.id from ranked r join radar_internal.match_documents d on d.id=r.id
    order by r.ord,d.id limit p_limit for update of d skip locked
  ), claimed as (
    update radar_internal.match_documents d set embed_lease=p_lease,embed_until=now()+interval '5 minutes'
      from picked p where d.id=p.id returning d.*
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',c.id,'text',concat_ws(chr(10),c.title,c.context),
    'language',case when h.outlet_id in ('radio-canada','la-presse','le-devoir') then 'fr' end))),'[]'::jsonb)
    into result from claimed c left join radar_internal.news_headlines h on h.id=c.headline_id;
  return result;
end $$;
