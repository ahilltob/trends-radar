begin;
-- Explicit test sequences leave the real identity generator untouched.
select set_config('radar.test_cursor', (coalesce(max(seq),0) + 1000000)::text, true)
from public.trends_radar_events;
insert into public.trends_radar_events (seq, event_key, payload) overriding system value
select current_setting('radar.test_cursor')::bigint + n*3, 'page-test-' || n,
       jsonb_build_object('type','cycle','time','2026-01-01T00:00:00Z','source','google','sample',n)
from generate_series(1,2005) n;
select set_config('radar.test_reader',
  translate(rtrim(encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'base64'),'='),'+/','-_'),true) is not null;
insert into radar_internal.reader_keys values(sha256(convert_to(current_setting('radar.test_reader'),'UTF8')));
set local role anon;
do $test$
declare
  base bigint := current_setting('radar.test_cursor')::bigint;
  first_page jsonb;
  more jsonb;
begin
  perform set_config('request.headers','{}',true);
  begin
    perform public.read_trends_radar_page(base);
    raise exception 'Journal was readable without a token';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.headers',jsonb_build_object('x-radar-read-token',current_setting('radar.test_reader'))::text,true);
  first_page := public.read_trends_radar_page(base);
  if (first_page->>'through')::bigint <> base+6015 or
      first_page->'cursors' <> jsonb_build_array(base+3000,base+6000) or
      jsonb_array_length(first_page->'rows') <> 1000 or
      first_page#>>'{rows,999,1,sample}' <> '1000' then raise exception 'Wrong first page'; end if;
  more := public.read_trends_radar_page(base+3000,base+6015);
  if more->'cursors' <> '[]'::jsonb or jsonb_array_length(more->'rows') <> 1000 or
      more#>>'{rows,0,1,sample}' <> '1001' then raise exception 'Invalid second page'; end if;
  more := public.read_trends_radar_page(base+6000,base+6015);
  if jsonb_array_length(more->'rows') <> 5 or more#>>'{rows,4,1,sample}' <> '2005' then raise exception 'Missing tail'; end if;
  more := public.read_trends_radar_page(base+6000,base+6000);
  if more->'rows' <> '[]'::jsonb then raise exception 'Pinned read crossed its revision'; end if;
  begin
    perform seq from public.trends_radar_events limit 1;
    raise exception 'Reader could access the journal directly';
  exception when insufficient_privilege then null;
  end;
end;
$test$;
rollback;
