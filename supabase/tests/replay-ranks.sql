begin;
select set_config('radar.test_replay_base', (coalesce(max(seq),0) + 2000000)::text, true)
from public.trends_radar_events;
select set_config('radar.test_replay_reader',
  translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_'), true) is not null;
insert into radar_internal.reader_keys
  values (sha256(convert_to(current_setting('radar.test_replay_reader'), 'UTF8')));

-- Exact mirror of test/replay-ranks.test.mjs plus multi-poll unlisted gaps and Unicode.
insert into public.trends_radar_events(seq, event_key, payload) overriding system value
select current_setting('radar.test_replay_base')::bigint + i, 'replay-test-' || i,
       jsonb_build_object('type','feed','source',src,'locationId',loc,'time',observed) || body::jsonb
from (values
  (1,  'google', 'CA', '2026-12-05T00:00:00.000Z', '{"rows":[{"title":"Early unrelated"}]}'),
  (2,  'google', 'CA', '2026-12-05T01:00:00.000Z', '{"rows":[{"title":"Unrelated"}]}'),
  (3,  'google', 'CA', '2026-12-05T03:00:00.000Z', '{"rows":[{"title":"Other"},{"title":"#NorthernLights"}]}'),
  (4,  'google', 'CA', '2026-12-05T02:00:00.000Z', '{"rows":[{"title":"Other"},{"title":"Else"},{"title":"Northern Lights"}]}'),
  (5,  'google', 'CA', '2026-12-05T04:00:00.000Z', '{"error":"Unavailable"}'),
  (6,  'google', 'CA', '2026-12-05T05:00:00.000Z', '{"rows":[]}'),
  (7,  'google', 'CA', '2026-12-05T06:00:00.000Z', '{"rows":[{"title":"Else"}]}'),
  (8,  'google', 'CA', '2026-12-05T07:00:00.000Z', '{"error":"Unavailable"}'),
  (9,  'google', 'CA', '2026-12-05T08:00:00.000Z', '{"rows":[{"title":"Northern Lights"},{"title":"#NorthernLights"}]}'),
  (10, 'google', 'CA', '2026-12-05T09:00:00.000Z', '{"rows":[{"title":"After 1"}]}'),
  (11, 'google', 'CA', '2026-12-05T10:00:00.000Z', '{"rows":[{"title":"After 2"}]}'),
  (12, 'google', 'CA', '2026-12-05T11:00:00.000Z', '{"rows":[{"title":"After 3"}]}'),
  (13, 'google', 'retired-metro', '2026-12-05T02:00:00.000Z', '{"rows":[{"title":"Northern Lights"}]}'),
  (14, 'x', 'x-toronto', '2026-12-05T01:00:00.000Z', '{"rows":[{"title":"Northern Lights"},{"title":"Montréal\u2019s Été"}]}'),
  (15, 'x', 'x-toronto', '2026-12-05T02:00:00.000Z', '{"rows":[{"title":"Montréal\u2019s Été"}]}')
) v(i, src, loc, observed, body);

-- Also test long unlisted gap compression inside a single feed.
insert into public.trends_radar_events(seq, event_key, payload) overriding system value
select current_setting('radar.test_replay_base')::bigint + 20 + n, 'replay-gap-' || n,
  jsonb_build_object('type','feed','source','google','locationId','CA-ON',
    'time', to_char(timestamptz '2026-12-06T00:00:00Z' + n * interval '15 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'rows', case when n in (5, 35) then '[{"title":"Gap Story"}]'::jsonb else '[{"title":"Noise"}]'::jsonb end)
from generate_series(1, 40) n;

set local role anon;
do $test$
declare
  base bigint := current_setting('radar.test_replay_base')::bigint;
  titles jsonb;
  page jsonb;
  p1 jsonb;
  p2 jsonb;
  p3 jsonb;
  all_snaps jsonb := '[]'::jsonb;
  cur jsonb;
  delta jsonb;
  gap_page jsonb;
begin
  perform set_config('request.headers', '{}', true);
  begin
    perform public.read_trends_radar_replay_titles('northernlights');
    raise exception 'Anonymous reader accessed replay titles';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.read_trends_radar_replay_page(array['Northern Lights'], array['CA']);
    raise exception 'Anonymous reader accessed replay page';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.read_trends_radar_live_delta(base);
    raise exception 'Anonymous reader accessed live delta';
  exception when insufficient_privilege then null;
  end;
  begin
    perform seq from radar_internal.topic_ranks limit 1;
    raise exception 'Anonymous reader accessed private topic_ranks';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.headers',
    jsonb_build_object('x-radar-read-token', current_setting('radar.test_replay_reader'))::text, true);

  titles := public.read_trends_radar_replay_titles('northernlights');
  if not (titles @> '["Northern Lights", "#NorthernLights"]'::jsonb) then
    raise exception 'Missing Northern Lights aliases: %', titles;
  end if;
  titles := public.read_trends_radar_replay_titles('montréal''sété');
  if not (titles @> jsonb_build_array('Montréal' || chr(8217) || 's Été')) then
    raise exception 'Missing Unicode alias: %', titles;
  end if;

  page := public.read_trends_radar_replay_page(
    array['Northern Lights', '#NorthernLights'], array['CA'], base + 15
  );
  if (page->>'revision')::bigint <> base + 15 or page->'next' is distinct from 'null'::jsonb then
    raise exception 'Unexpected revision or next cursor: %', page;
  end if;
  if jsonb_array_length(page->'feeds') <> 2 or
     page#>>'{feeds,0,locationId}' <> 'CA' or
     page#>>'{feeds,1,locationId}' <> 'x-toronto' then
    raise exception 'Unexpected feed list or scope filtering: %', page->'feeds';
  end if;
  -- CA should have 9 snapshots: prev_poll (01:00), 02:00..08:00, and exit_poll (09:00),
  -- skipping Early unrelated (00:00) and After 2/3 (10:00, 11:00).
  if page#>'{feeds,0,snapshots}' is distinct from '[
    {"time":"2026-12-05T01:00:00.000Z","rank":null,"total":1},
    {"time":"2026-12-05T02:00:00.000Z","rank":3,"total":3},
    {"time":"2026-12-05T03:00:00.000Z","rank":2,"total":2},
    {"time":"2026-12-05T04:00:00.000Z","rank":2,"total":2,"error":true},
    {"time":"2026-12-05T05:00:00.000Z","rank":null,"total":0},
    {"time":"2026-12-05T06:00:00.000Z","rank":null,"total":1},
    {"time":"2026-12-05T07:00:00.000Z","rank":null,"total":1,"error":true},
    {"time":"2026-12-05T08:00:00.000Z","rank":1,"total":2},
    {"time":"2026-12-05T09:00:00.000Z","rank":null,"total":1}
  ]'::jsonb then
    raise exception 'Unexpected CA snapshots: %', page#>'{feeds,0,snapshots}';
  end if;
  if page#>'{feeds,1,snapshots}' is distinct from '[
    {"time":"2026-12-05T01:00:00.000Z","rank":1,"total":2},
    {"time":"2026-12-05T02:00:00.000Z","rank":null,"total":1}
  ]'::jsonb then
    raise exception 'Unexpected X snapshots: %', page#>'{feeds,1,snapshots}';
  end if;

  -- Verify multi-page continuation at tiny page size (including mid-feed and across feeds).
  cur := null;
  loop
    p1 := public.read_trends_radar_replay_page(
      array['Northern Lights', '#NorthernLights'], array['CA'], base + 15,
      cur->>0, cur->>1, cur->>2, (cur->>3)::bigint, 3
    );
    all_snaps := all_snaps || (
      select coalesce(jsonb_agg(jsonb_build_object('loc', f->>'locationId', 'snap', s)), '[]'::jsonb)
      from jsonb_array_elements(p1->'feeds') f
      cross join lateral jsonb_array_elements(f->'snapshots') s
    );
    cur := p1->'next';
    exit when cur is null or cur = 'null'::jsonb;
  end loop;
  if jsonb_array_length(all_snaps) <> 11 then
    raise exception 'Paginated snapshot count mismatch: % (% items)', all_snaps, jsonb_array_length(all_snaps);
  end if;
  -- Verify error poll at 04:00 (4th item overall, 1st item on page 2!) kept carried rank=2.
  if all_snaps#>'{3,snap}' is distinct from '{"time":"2026-12-05T04:00:00.000Z","rank":2,"total":2,"error":true}'::jsonb then
    raise exception 'Mid-feed page split lost error carry-forward: %', all_snaps#>'{3,snap}';
  end if;

  -- Verify long unlisted gap compression: 40 polls with hits at n=5 and n=35
  -- keeps only n=4 (prev), 5 (hit), 6 (exit), 34 (before re-entry), 35 (hit), 36 (exit) = 6 rows!
  gap_page := public.read_trends_radar_replay_page(array['Gap Story'], array['CA-ON']);
  if jsonb_array_length(gap_page#>'{feeds,0,snapshots}') <> 6 then
    raise exception 'Gap compression expected 6 snapshots, got %: %',
      jsonb_array_length(gap_page#>'{feeds,0,snapshots}'), gap_page;
  end if;

  -- Verify live delta RPC: unchanged at current max seq, incremental after earlier seq.
  delta := public.read_trends_radar_live_delta(base + 60);
  if (delta->>'unchanged')::boolean is not true then
    raise exception 'Expected unchanged delta at ceiling: %', delta;
  end if;
  delta := public.read_trends_radar_live_delta(base + 15);
  if (delta->>'unchanged')::boolean is not false or (delta->>'truncated')::boolean is not false or
     jsonb_array_length(delta->'sightings') <> 2 then
    raise exception 'Unexpected incremental delta after base+15: %', delta;
  end if;
end $test$;

-- Verify backdated earliest update appears in live delta via live_sighting_revisions.
reset role;
insert into public.trends_radar_events(seq, event_key, payload) overriding system value values
  (current_setting('radar.test_replay_base')::bigint + 61, 'replay-backdate-1',
   '{"type":"feed","source":"google","locationId":"CA-ON","time":"2026-12-05T00:00:00.000Z","rows":[{"title":"Gap Story"}]}'::jsonb);

set local role anon;
do $test$
declare
  base bigint := current_setting('radar.test_replay_base')::bigint;
  delta jsonb;
begin
  perform set_config('request.headers',
    jsonb_build_object('x-radar-read-token', current_setting('radar.test_replay_reader'))::text, true);
  delta := public.read_trends_radar_live_delta(base + 60);
  if jsonb_array_length(delta->'sightings') <> 1 or
     delta#>>'{sightings,0,2}' <> 'Gap Story' or
     delta#>>'{sightings,0,3}' <> '2026-12-05T00:00:00.000Z' then
    raise exception 'Backdated sighting missing from live delta: %', delta;
  end if;
end $test$;
rollback;
