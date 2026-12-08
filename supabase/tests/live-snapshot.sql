begin;
select set_config('radar.test_live_base',(coalesce(max(seq),0)+1000000)::text,true)
from public.trends_radar_events;
select set_config('radar.test_live_reader',
  translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_'),true) is not null;
insert into radar_internal.reader_keys values(sha256(convert_to(current_setting('radar.test_live_reader'),'UTF8')));

insert into public.trends_radar_events(seq,event_key,payload) overriding system value
select current_setting('radar.test_live_base')::bigint+i, 'live-seed-test-'||i,
       jsonb_build_object('type','feed','source','google','locationId','__live-test','time',observed)||body::jsonb
from (values
  (1,'2026-01-01T12:05Z','{"rows":[{"title":"A","url":"newer-copy"},{"title":"B"}]}'),
  (2,'2026-01-01T11:50Z','{"rows":[{"title":" "},{"title":" A ","searchVolume":200,"url":"oldest-copy","context":"irrelevant"},{"title":"A","url":"duplicate"}]}'),
  (3,'2026-01-01T12:20Z','{"rows":[]}'),
  (4,'2026-01-01T12:30Z','{"error":"timeout"}'),
  (5,'2026-01-01T12:15Z','{"rows":[{"title":"#A"},{"title":"A","url":"late-arrival"}]}'),
  (6,'2026-01-01T11:50Z','{"rows":[{"title":"A","url":"later-sequence-at-equal-time"}]}')
) v(i,observed,body);
insert into public.trends_radar_events(seq,event_key,payload) overriding system value
select current_setting('radar.test_live_base')::bigint+i, 'live-seed-test-'||i,
       jsonb_build_object('time','2026-01-01T12:30Z')||body::jsonb
from (values
  (10,'{"type":"directory","locations":[{"id":"__A"},{"id":"__B"}]}'),
  (11,'{"type":"directory","locations":[{"id":"__B","name":"new"}]}'),
  (12,'{"type":"directory","locations":[]}'),
  (13,'{"type":"cycle","source":"google","completedAt":"2026-01-01T13:00Z"}'),
  (14,'{"type":"cycle","source":"google","state":"collecting"}')
) v(i,body);

-- Check a backfill with overlapping ranges arriving out of order, including
-- duplicated titles in a feed. Projection must agree with ongoing inserts.
delete from radar_internal.live_sightings where location='__live-test';
do $$
declare base bigint := current_setting('radar.test_live_base')::bigint;
begin
  perform radar_internal.project_live_events(base+3,base+6);
  perform radar_internal.project_live_events(base+1,base+3);
  perform radar_internal.project_live_events(base+1,base+6);
end $$;

set local role anon;
do $test$
declare
  base bigint := current_setting('radar.test_live_base')::bigint;
  snap jsonb;
  brief jsonb;
  sight jsonb;
  heads bigint[];
begin
  perform set_config('request.headers','{}',true);
  begin
    perform public.read_trends_radar_live_snapshot(false);
    raise exception 'Anonymous reader could access live status without credentials';
  exception when insufficient_privilege then null;
  end;
  begin
    perform seq from radar_internal.live_heads limit 1;
    raise exception 'Anonymous reader could read the private snapshot tables';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',current_setting('radar.test_live_reader'))::text,true);
  snap:=public.read_trends_radar_live_snapshot();
  brief:=public.read_trends_radar_live_snapshot(false);
  if (snap->>'through')::bigint <> base+14 or brief->'sightings' <> '[]'::jsonb or
      (brief-'sightings') is distinct from (snap-'sightings') then raise exception 'Incorrect revision or status snapshot'; end if;
  select v into strict sight from jsonb_array_elements(snap->'sightings') v where v->>1='__live-test' and v->>2='A';
  if sight <> jsonb_build_array('google','__live-test','A','2026-01-01T11:50Z',base+2,2,
      '{"searchVolume":200,"url":"oldest-copy"}'::jsonb,base+1,1) then raise exception 'Incorrect earliest sighting or discovery order: %',sight; end if;
  if (select array_agg(v->>2 order by n) from jsonb_array_elements(snap->'sightings') with ordinality as t(v,n)
      where v->>1='__live-test') is distinct from array['A','B','#A'] then raise exception 'Raw title ordering changed'; end if;
  select array_agg((v->>0)::bigint-base order by n) into heads
    from jsonb_array_elements(snap->'feeds') with ordinality as t(v,n) where v#>>'{1,locationId}'='__live-test';
  if heads is distinct from array[3,4]::bigint[] then raise exception 'Lost empty success or last error'; end if;
  select array_agg((v->>0)::bigint-base order by n) into heads
    from jsonb_array_elements(snap->'directories') with ordinality as t(v,n) where (v->>0)::bigint>base;
  if heads is distinct from array[10,11,12]::bigint[] then raise exception 'Lost directory state'; end if;
  select array_agg((v->>0)::bigint-base order by n) into heads
    from jsonb_array_elements(snap->'cycles') with ordinality as t(v,n) where (v->>0)::bigint>base;
  if heads is distinct from array[13,14]::bigint[] then raise exception 'Lost completed cycle'; end if;
end $test$;
rollback;
