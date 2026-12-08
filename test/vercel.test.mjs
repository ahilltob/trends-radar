import assert from 'node:assert/strict';
import test from 'node:test';
import live from '../api/live.js';
import status from '../api/status.js';
import posts from '../api/x/posts.js';
import replay from '../api/replay.js';
import ask from '../api/ask.js';

async function invoke(route, url, method = 'GET', body) {
  const result = {};
  await route({ method, url, body, headers: { host: 'radar.example', ...(body && {'content-type':'application/json'}) } }, {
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
  const event = { type: 'feed', source: 'google', locationId: 'CA', time, rows: [{ title: 'Northern lights' }] };
  let unavailable = true;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    if (url.pathname.endsWith('/read_trends_radar_live_snapshot')) {
      if (unavailable) return new Response(null, {status:503});
      const {include_sightings} = JSON.parse(options.body);
      return Response.json({through:2, directories:[], cycles:[], feeds:[[2,event]],
        sightings:include_sightings ? [['google','CA','Northern lights',time,2,1,{},2,1]] : []});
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

  const nextCall = calls.length;
  const result = await invoke(live, '/api/live');
  assert.deepEqual(JSON.parse(calls[nextCall].options.body), {include_sightings:true});
  assert.equal(calls.length,nextCall + 1);
  assert.equal(result.code, 200);
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.equal(result.body.mode, 'live');
  assert.equal(result.body.observations[0].time, time);
  assert.equal(result.body.latestFeeds[0].rows[0].title, 'Northern lights');
  const replayData = await invoke(replay, '/api/replay?topic=' + result.body.topics[0].id);
  assert.equal(replayData.code, 200);
  assert.deepEqual(replayData.body.feeds[0].snapshots, [{time,rank:1,total:1}]);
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
  for (const { url, options } of calls) {
    assert.ok(['https://radar.example/rest/v1/rpc/read_trends_radar_page',
      'https://radar.example/rest/v1/rpc/read_trends_radar_live_snapshot'].includes(url));
    assert.equal(options.method, 'POST');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('apikey'), settings.SUPABASE_PUBLISHABLE_KEY);
    assert.equal(headers.get('x-radar-read-token'), settings.RADAR_READ_TOKEN);
  }
});
