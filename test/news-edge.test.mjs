import assert from 'node:assert/strict';
import test from 'node:test';
import { handleNewsCollection } from '../supabase/functions/radar-news/handler.mjs';
import { NEWS_OUTLETS } from '../server/news.mjs';

const env = {SUPABASE_URL:'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY:'sb_secret_test'};
const token = 'a'.repeat(64);
const slot = '2026-12-05T12:00:00Z';
function call(headers = {'x-radar-cron':token}) {
  return new Request('https://example.supabase.co/functions/v1/radar-news', {method:'POST', headers});
}

test('news polling reaches publishers only after a new authorized scheduler claim', async () => {
  const unexpected = () => assert.fail('unexpected request');
  assert.equal((await handleNewsCollection(call({}),env,unexpected,unexpected)).status,403);
  const denied = () => Response.json({code:'42501'},{status:403});
  assert.equal((await handleNewsCollection(call(),env,denied,unexpected)).status,403);
  const paused = () => Response.json(null);
  assert.equal((await handleNewsCollection(call(),env,paused,unexpected)).status,200);
});

test('a failed outlet preserves successful outputs in the same poll and does not fetch trend providers', async () => {
  const seen = [];
  let saved;
  const db = async (url, options) => {
    assert.equal(url.origin, env.SUPABASE_URL);
    assert.equal(options.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
    if (url.pathname.endsWith('/claim_trends_radar_news')) {
      assert.deepEqual(JSON.parse(options.body), {p_token:token});
      return Response.json(slot);
    }
    assert.equal(url.pathname,'/rest/v1/rpc/finish_trends_radar_news');
    saved = JSON.parse(options.body);
    return new Response(null,{status:204});
  };
  const read = async outlet => {
    seen.push(outlet.id);
    if (outlet.id===NEWS_OUTLETS[0].id) throw new Error('Feed returned 503');
    return [{title:'Example',url:'https://example.org/story',publishedAt:null,outletId:outlet.id}];
  };
  const response = await handleNewsCollection(call(),env,db,read);
  assert.equal(response.status,200);
  assert.equal((await response.json()).failed,1);
  assert.deepEqual(seen.sort(),NEWS_OUTLETS.map(o => o.id).sort());
  assert.equal(saved.p_slot,slot);
  assert.equal(saved.p_outlets.length,NEWS_OUTLETS.length);
  assert.equal(saved.p_outlets[0].error,'Feed returned 503');
  assert.equal(saved.p_outlets[1].headlines[0].publishedAt,null);
  assert.ok(saved.p_outlets.every(o => Number.isFinite(Date.parse(o.observedAt))));
});
