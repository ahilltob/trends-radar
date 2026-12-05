import test from 'node:test';
import assert from 'node:assert/strict';
import { GOOGLE_LOCATIONS } from '../server/google.mjs';
import { GOOGLE_SHARDS, googleGroup, handleCollection } from '../supabase/functions/radar-collect/handler.mjs';

const env = { SUPABASE_URL:'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY:'fixture-key' };
const token = 'ab'.repeat(32);
const bucket = '2026-12-05T08:15:00Z';
function request(source = 'google', shard = 0, secret = token) {
  return new Request('https://example.test/radar-collect',{ method:'POST',
    headers:{ 'x-radar-cron':secret }, body:JSON.stringify({ source, shard }) });
}
function rss(geo) {
  return `<rss><channel><atom:link rel="self" href="https://trends.google.com/trending/rss?geo=${geo}"/><item><title>Example topic</title></item></channel></rss>`;
}

test('the fifteen Google groups cover each configured feed once and start with both countries', () => {
  const groups = Array.from({length:GOOGLE_SHARDS}, (_,slot) => googleGroup(slot));
  assert.deepEqual(groups.flat(),GOOGLE_LOCATIONS);
  assert.ok(groups.every(group => group.length >= 5 && group.length <= 6));
  assert.deepEqual(groups[0].slice(0,2).map(place => place.id),['CA','US']);
});

test('anonymous, unauthorized and already-claimed requests make no provider requests', async () => {
  assert.equal((await handleCollection(request('google',0,''),env,() => assert.fail())).status,403);
  const denied = async () => Response.json({code:'42501'},{status:403});
  assert.equal((await handleCollection(request(),env,denied)).status,403);
  let calls = 0;
  const duplicate = async url => {
    assert.match(url.pathname,/claim_trends_radar_poll$/); calls++;
    return Response.json(null);
  };
  assert.equal((await handleCollection(request(),env,duplicate)).status,200);
  assert.equal(calls,1);
});

test('Google rows get observation times and a failed save can retry without refetching', async () => {
  const polled=[], attempts=[];
  const fetchImpl = async (url,init) => {
    if(url.hostname==='trends.google.com') {
      const geo=url.searchParams.get('geo'); polled.push(geo);
      return new Response(rss(geo==='CA-AB'?'CA':geo));
    }
    if(url.pathname.endsWith('/claim_trends_radar_poll')) {
      assert.equal(JSON.parse(init.body).p_token,token);
      assert.equal(init.headers.Authorization,'Bearer fixture-key');
      return Response.json(bucket);
    }
    assert.match(url.pathname,/finish_trends_radar_poll$/);
    attempts.push(JSON.parse(init.body));
    return attempts.length === 1 ? Response.json({}, {status:503}) : new Response(null,{status:204});
  };
  const result=await handleCollection(request(),env,fetchImpl);
  assert.equal(result.status,200);
  assert.deepEqual(polled.sort(),googleGroup(0).map(place=>place.id).sort());
  assert.equal(attempts.length,2);
  assert.deepEqual(attempts[0],attempts[1]);
  const {p_events,p_summary,p_bucket}=attempts[0];
  assert.equal(p_bucket,bucket); assert.equal(p_summary.failed,1);
  assert.equal(p_events.find(e=>e.locationId==='CA').rows[0].title,'Example topic');
  assert.ok(p_events.every(e=>Number.isFinite(Date.parse(e.time))));
  assert.ok(p_events.find(e=>e.locationId==='CA-AB').error);
});

test('an X schedule cannot trigger paid requests with just a token or just the opt-in', async () => {
  let completions=0;
  const fetchImpl=async (url,init)=>{
    assert.equal(url.hostname,'example.supabase.co');
    if(url.pathname.endsWith('/claim_trends_radar_poll')) return Response.json(bucket);
    const result=JSON.parse(init.body);
    assert.equal(result.p_events.length,0);
    assert.ok(result.p_summary.error);
    completions++;
    return new Response(null,{status:204});
  };
  await handleCollection(request('x'),{...env,X_BEARER_TOKEN:'fixture'},fetchImpl);
  await handleCollection(request('x'),{...env,X_PAID_COLLECTION_ENABLED:'true'},fetchImpl);
  assert.equal(completions,2);
});

test('enabled X poll records only verified trend feeds and directory data', async () => {
  const calls=[];
  const fetchImpl=async (url,init)=>{
    if(url.hostname==='api.x.com'){
      calls.push(url.pathname);
      if(url.pathname==='/2/trends/locations')return Response.json({data:[
        {country_code:'CA',place_type:'town',name:'Toronto',woeid:12345}
      ]});
      assert.equal(url.pathname,'/2/trends/by/woeid/12345');
      return Response.json({data:[{trend_name:'#Example'}]});
    }
    if(url.pathname.endsWith('/claim_trends_radar_poll'))return Response.json(bucket);
    const {p_events}=JSON.parse(init.body);
    assert.deepEqual(p_events.map(e=>e.type),['directory','feed']);
    assert.equal(p_events[1].locationId,'x-toronto');
    return new Response(null,{status:204});
  };
  const result=await handleCollection(request('x'),{...env,X_PAID_COLLECTION_ENABLED:'true',X_BEARER_TOKEN:'fixture'},fetchImpl);
  assert.equal(result.status,200);
  assert.deepEqual(calls,['/2/trends/locations','/2/trends/by/woeid/12345']);
});

test('X direct observations survive a partial rate limit and keep the retry time', async () => {
  const trendPaths = [], completions = [];
  const fetchImpl = async (url,init) => {
    if (url.hostname === 'api.x.com') {
      if (url.pathname.endsWith('/locations') || url.pathname.endsWith('/available.json')) return new Response('',{status:404});
      trendPaths.push(url.pathname);
      if (url.pathname.endsWith('/23424775')) return Response.json({data:[{trend_name:'Observed in Canada'}]});
      return new Response('',{status:429,headers:{'retry-after':'120'}});
    }
    if (url.pathname.endsWith('/claim_trends_radar_poll')) return Response.json(bucket);
    completions.push(JSON.parse(init.body));
    return new Response(null,{status:204});
  };
  const result = await handleCollection(request('x'),{...env,X_PAID_COLLECTION_ENABLED:'true',X_BEARER_TOKEN:'fixture'},fetchImpl);
  const report = await result.json();
  assert.equal(report.ok,1);
  assert.equal(report.skipped,22);
  assert.match(report.error,/rate limit/i);
  assert.ok(Date.parse(report.retryAt) > Date.now());
  const [directory,feed] = completions[0].p_events;
  assert.equal(directory.method,'feed-response');
  assert.equal(directory.complete,false);
  assert.deepEqual(directory.locations.map(place=>place.id),['x-ca']);
  assert.equal(feed.rows[0].title,'Observed in Canada');
  assert.ok(Date.parse(feed.time) <= Date.parse(directory.time));
  assert.equal(trendPaths.filter(path=>path.endsWith('/23424775')).length,1);
  assert.ok(trendPaths.length <= 3);
});
