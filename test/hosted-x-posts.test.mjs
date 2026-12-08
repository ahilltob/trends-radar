import assert from 'node:assert/strict';
import test from 'node:test';
import posts from '../api/x/posts.js';
import { topicId } from '../server/store.mjs';

async function click(topic, method = 'GET', headers = {}) {
  const result = {};
  await posts({ method, url: '/api/x/posts?topic=' + encodeURIComponent(topic),
    headers: { host: 'radar.example', ...headers } }, {
    setHeader() {},
    writeHead(status) { result.status = status; },
    end(body) { if (body) result.body = JSON.parse(body); }
  });
  return result;
}

test('hosted post clicks check only saved X titles and reuse the paid cache', async t => {
  const env = {
    SUPABASE_URL: 'https://radar.example', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    RADAR_READ_TOKEN: 'r'.repeat(43), RADAR_X_CACHE_TOKEN: 'c'.repeat(43),
    X_PAID_COLLECTION_ENABLED: 'false', X_BEARER_TOKEN: 'fixture'
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }

  let dbDown = false, saved, episodeKey;
  const paths = [];
  const rawTitle = '#NorthernLights';
  const id = topicId('northern lights');
  const captured = new Date(Date.now()-600_000).toISOString();
  const authored = new Date(Date.parse(captured)-60_000).toISOString();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    paths.push(url.pathname);
    if (url.hostname === 'api.x.com') {
      assert.equal(url.pathname, '/2/tweets/search/recent');
      assert.equal(url.searchParams.get('query'),rawTitle + ' place_country:CA -is:retweet');
      assert.equal(url.searchParams.get('max_results'),'10');
      assert.equal(url.searchParams.get('end_time'),captured);
      return Response.json({ data: [{ id: '123', text: 'Fixture post', created_at:authored,geo:{place_id:'tag'} }],
        includes:{places:[{id:'tag',country_code:'CA',place_type:'country',name:'Canada',full_name:'Canada'}]} });
    }
    assert.equal(url.hostname, 'radar.example');
    assert.equal(options.headers.apikey, env.SUPABASE_PUBLISHABLE_KEY);
    assert.equal(options.headers['x-radar-read-token'], env.RADAR_READ_TOKEN);
    if (url.pathname.endsWith('/read_trends_radar_x_titles')) {
      assert.deepEqual(JSON.parse(options.body), {});
      return dbDown ? new Response(null, { status: 503 }) : Response.json([rawTitle, 'Northern lights']);
    }
    assert.equal(options.headers['x-radar-x-cache-token'], env.RADAR_X_CACHE_TOKEN);
    const args = JSON.parse(options.body);
    if (url.pathname.endsWith('/resolve_trends_radar_x_post_episode')) {
      assert.deepEqual(args.p_titles,[rawTitle,'Northern lights']);
      return Response.json({title:rawTitle,locationId:'x-ca',runStartedAt:captured,observedAt:captured,current:true});
    }
    if (url.pathname.endsWith('/read_trends_radar_saved_x_posts')) {
      if (args.p_keys.length === 3) {
        assert.match(args.p_keys[0],/^live-public_/);
        assert.match(args.p_keys[1],/^live-episode_/);
        assert.equal(args.p_keys[2],id);
        return Response.json({});
      }
      [episodeKey] = args.p_keys;
      assert.match(episodeKey,/^live-geo_/);
      return Response.json(saved ? {[episodeKey]:saved} : {});
    }
    assert.equal(args.p_topic,episodeKey);
    if (url.pathname.endsWith('/claim_trends_radar_x_posts')) return Response.json(saved || { state: 'owner' });
    assert.equal(url.pathname, '/rest/v1/rpc/finish_trends_radar_x_posts');
    saved = { state: 'ready', posts: args.p_posts, fetchedAt: new Date().toISOString() };
    return Response.json(saved);
  });

  assert.equal((await click(id)).status, 503);
  assert.ok(!paths.some(path => path.includes('claim') || path.includes('/tweets/')));
  paths.length = 0;
  process.env.X_PAID_COLLECTION_ENABLED = 'true';
  assert.equal((await click(id, 'HEAD')).status, 405);
  assert.equal((await click(id, 'GET', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await click(id, 'GET', { origin: 'https://other.example' })).status, 403);
  assert.equal((await click('malformed')).status, 404);
  assert.deepEqual(paths, []);

  dbDown = true;
  const outage = await click(id);
  assert.equal(outage.status, 503);
  assert.match(outage.body.error, /saved X trend list/);
  dbDown = false;
  assert.equal((await click(topicId('Never collected'))).status, 404);
  assert.deepEqual(paths, Array(2).fill('/rest/v1/rpc/read_trends_radar_x_titles'));

  const first = await click(id), second = await click(id);
  assert.equal(first.status, 200);
  assert.equal(first.body.cached, false);
  assert.equal(first.body.searchScope, 'regional');
  assert.equal(first.body.postRegion.id, 'CA');
  assert.equal(first.body.posts[0].text, 'Fixture post');
  assert.deepEqual(second.body, { ...first.body, cached: true });
  process.env.X_PAID_COLLECTION_ENABLED = 'false';
  assert.deepEqual((await click(id)).body,second.body);
  assert.equal(paths.filter(path => path === '/2/tweets/search/recent').length, 1);
  assert.ok(!paths.some(path => path.includes('read_trends_radar_page')));
});
