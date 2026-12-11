import assert from 'node:assert/strict';
import test from 'node:test';
import live from '../api/live.js';
import status from '../api/status.js';
import posts from '../api/x/posts.js';
import replay from '../api/replay.js';
import ask from '../api/ask.js';
import { hostedRoute } from '../server/vercel.mjs';
import { mergeLiveDelta } from '../public/observation-wire.mjs';

async function invoke(route, url, method = 'GET', body, extraHeaders = {}) {
  const result = {};
  await route({ method, url, body, headers: { host: 'radar.example', ...(body && {'content-type':'application/json'}), ...extraHeaders } }, {
    setHeader() {},
    writeHead(code, headers) { Object.assign(result, { code, headers }); },
    end(body) { result.body = JSON.parse(body); }
  });
  return result;
}

test('Vercel API routes use the private reader and recover after a failed cold start', async t => {
  const settings = {
    SUPABASE_URL: 'https://radar.example', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    RADAR_READ_TOKEN: 'r'.repeat(43), X_PAID_COLLECTION_ENABLED: 'false', X_BEARER_TOKEN: 'fixture',
    SUPABASE_SECRET_KEY: 'sb_secret_never_used'
  };
  for (const [key, value] of Object.entries(settings)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }

  const time = new Date().toISOString();
  const later = new Date(Date.parse(time) + 60_000).toISOString();
  const event = { type: 'feed', source: 'google', locationId: 'CA', time, rows: [{ title: 'Northern lights' }] };
  const event2 = { type: 'feed', source: 'google', locationId: 'CA', time: later, rows: [{ title: 'Northern lights' }, { title: 'Solar flare' }] };
  let unavailable = true;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    if (url.pathname.endsWith('/read_trends_radar_live_snapshot')) {
      if (unavailable) return new Response(null, {status:503});
      return Response.json({through:2, directories:[], cycles:[], feeds:[[2,event]], sightings:[]});
    }
    if (url.pathname.endsWith('/read_trends_radar_live_sightings')) {
      return Response.json({through:2, sightings:[['google','CA','Northern lights',time,2,1,{},2,1]], next:null});
    }
    if (url.pathname.endsWith('/read_trends_radar_live_delta')) {
      return Response.json({
        through:3, unchanged:false, truncated:false, directories:[], cycles:[],
        feeds:[[3,event2]],
        sightings:[['google','CA','Solar flare',later,3,2,{},3,2]]
      });
    }
    if (url.pathname.endsWith('/read_trends_radar_replay_titles')) {
      const { p_fold } = JSON.parse(options.body);
      return Response.json(p_fold === 'northernlights' ? ['Northern lights'] : []);
    }
    if (url.pathname.endsWith('/read_trends_radar_replay_page')) {
      return Response.json({
        revision:2,
        feeds:[{source:'google',locationId:'CA',snapshots:[{time,rank:1,total:1}]}],
        next:null
      });
    }
    const { after_seq } = JSON.parse(options.body);
    if (after_seq === 0) return Response.json({ through:2, cursors:[1],
      rows:[[1,{ type:'directory', time, locations:[] }]] });
    if (unavailable) return new Response(null, { status: 503 });
    return Response.json({ through:2, cursors:[], rows:after_seq === 1 ? [[2,event]] : [] });
  });

  delete process.env.RADAR_READ_TOKEN;
  assert.equal((await invoke(live, '/api/live')).code, 503);
  assert.equal(calls.length, 0);
  process.env.RADAR_READ_TOKEN = settings.RADAR_READ_TOKEN;
  assert.equal((await invoke(live, '/api/live')).code, 503);
  unavailable = false;

  // Fast current-only load skips paginated sightings completely.
  const currentStart = calls.length;
  const current = await invoke(live, '/api/live?current=1');
  assert.equal(current.code, 200);
  assert.equal(current.body.currentOnly, true);
  assert.equal(current.body.latestFeeds[0].rows[0].title, 'Northern lights');
  assert.equal(calls.length, currentStart + 1);
  assert.ok(calls[currentStart].url.endsWith('/read_trends_radar_live_snapshot'));

  // Full live load reads snapshot heads + paginated sightings.
  const nextCall = calls.length;
  const result = await invoke(live, '/api/live');
  assert.deepEqual(JSON.parse(calls[nextCall].options.body), {include_sightings:false});
  assert.ok(calls[nextCall + 1].url.endsWith('/read_trends_radar_live_sightings'));
  assert.equal(calls.length, nextCall + 2);
  assert.equal(result.code, 200);
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.equal(result.body.mode, 'live');
  assert.equal(result.body.currentOnly, undefined);
  assert.equal(result.body.observations[0].time, time);
  assert.equal(result.body.latestFeeds[0].rows[0].title, 'Northern lights');

  // Cold-start delta refresh calls read_trends_radar_live_delta without scanning sightings.
  const coldLive = hostedRoute('/api/live');
  const deltaStart = calls.length;
  const deltaRes = await invoke(coldLive, '/api/live?since=2&delta=1', 'GET', undefined, {'x-radar-format':'compact'});
  assert.equal(deltaRes.code, 200);
  assert.equal(deltaRes.body.delta, true);
  assert.equal(deltaRes.body.baseRevision, '2');
  assert.equal(deltaRes.body.revision, '3');
  assert.equal(calls.length, deltaStart + 1);
  assert.ok(calls[deltaStart].url.endsWith('/read_trends_radar_live_delta'));
  const merged = mergeLiveDelta(result.body, deltaRes.body);
  assert.deepEqual(merged.topics.map(t => t.title), ['Northern lights', 'Solar flare']);
  assert.equal(merged.observations.length, 2);

  // Replay queries Postgres directly without calling read_trends_radar_page.
  const replayStart = calls.length;
  const replayData = await invoke(replay, '/api/replay?topic=' + result.body.topics[0].id);
  assert.equal(replayData.code, 200);
  assert.deepEqual(replayData.body.feeds[0].snapshots, [{time,rank:1,total:1}]);
  assert.deepEqual(calls.slice(replayStart).map(c => new URL(c.url).pathname.split('/').at(-1)),
    ['read_trends_radar_replay_titles', 'read_trends_radar_replay_page']);
  assert.equal((await invoke(replay, '/api/replay?topic=unknown')).code, 404);
  assert.equal((await invoke(replay, '/api/replay?topic=' + result.body.topics[0].id + '&cursor=oops')).code, 400);

  assert.equal((await invoke(status, '/api/status')).body.google.intervalMinutes, 15);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {include_sightings:false});
  assert.equal((await invoke(live, '/api/live', 'POST')).code, 405);
  const savedAnswer = await invoke(ask, '/api/ask', 'POST', {
    question:'What is trending in Canada?', context:{mode:'live',source:'google'}
  });
  assert.equal(savedAnswer.code,200);
  assert.equal(savedAnswer.body.mode,'saved');
  assert.equal(savedAnswer.body.sources[0].topicId,result.body.topics[0].id);
  const disabled = await invoke(posts, '/api/x/posts?topic=example');
  assert.equal(disabled.code, 503);
  assert.match(disabled.body.error, /paid X collection is off/i);
  const allowedRpcs = new Set([
    'https://radar.example/rest/v1/rpc/read_trends_radar_page',
    'https://radar.example/rest/v1/rpc/read_trends_radar_live_snapshot',
    'https://radar.example/rest/v1/rpc/read_trends_radar_live_sightings',
    'https://radar.example/rest/v1/rpc/read_trends_radar_live_delta',
    'https://radar.example/rest/v1/rpc/read_trends_radar_replay_titles',
    'https://radar.example/rest/v1/rpc/read_trends_radar_replay_page'
  ]);
  for (const { url, options } of calls) {
    assert.ok(allowedRpcs.has(url), 'Unexpected RPC URL: ' + url);
    assert.equal(options.method, 'POST');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('apikey'), settings.SUPABASE_PUBLISHABLE_KEY);
    assert.equal(headers.get('x-radar-read-token'), settings.RADAR_READ_TOKEN);
  }
});
