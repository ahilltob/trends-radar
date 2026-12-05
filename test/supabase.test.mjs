import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseStore, supabaseConfigured } from '../server/supabase.mjs';
import { createRadarServer } from '../server/main.mjs';

const credentials = {SUPABASE_URL:'https://radar.example', SUPABASE_SECRET_KEY:'sb_secret_fixture'};
const time = new Date().toISOString();
const event = {type:'feed', source:'google', locationId:'CA-ON', time, rows:[{title:'Aurora'}]};

test('cloud settings require a complete server-only connection', () => {
  assert.equal(supabaseConfigured({}),false);
  assert.throws(()=>supabaseConfigured({SUPABASE_SECRET_KEY:'sb_secret_fixture'}),/Set both/);
  assert.throws(()=>createSupabaseStore({...credentials,SUPABASE_SECRET_KEY:'sb_publishable_fixture'}),/secret key/);
  assert.throws(()=>createSupabaseStore({...credentials,SUPABASE_URL:'http://radar.example'}),/HTTPS/);
});

test('Supabase journal tails stable sequence pages and uses the restricted append RPC', async () => {
  const journal = [{seq:1,payload:event}];
  const queried = [];
  const store = createSupabaseStore(credentials, async (url, options) => {
    assert.equal(options.headers.apikey, credentials.SUPABASE_SECRET_KEY);
    assert.equal(options.headers.Authorization, undefined);
    if (options.method === 'POST') {
      assert.equal(url.pathname, '/rest/v1/rpc/append_trends_radar_events');
      const {batch} = JSON.parse(options.body);
      for (const payload of batch) {
        if (!journal.some(row=>JSON.stringify(row.payload)===JSON.stringify(payload))) journal.push({seq:journal.length+1,payload});
      }
      return new Response(null,{status:204});
    }
    assert.equal(url.pathname,'/rest/v1/trends_radar_events');
    const lower = Number(url.searchParams.get('seq').slice(3));
    queried.push(lower);
    // Model a project that restricts page size below the requested limit.
    return Response.json(journal.filter(row=>row.seq>lower).slice(0,1));
  });
  await store.load();
  const updated = {...event,time:new Date(Date.parse(time)+1_000).toISOString()};
  await store.record(updated);
  await store.record(updated);
  assert.deepEqual(queried,[0,1,1,2,2]);
  assert.equal(store.report().observations[0].time,time);
  assert.equal(store.report().latestFeeds[0].time,updated.time);
});

test('cloud API reports an external poll while its own paid and free schedulers stay idle', async t => {
  const cycle = {type:'cycle',source:'google',time,startedAt:time,completedAt:time,state:'ready',ok:1,failed:0,skipped:0,googleCoverage:'CA-ON'};
  const journal = [{seq:1,payload:event},{seq:2,payload:cycle}];
  const store = createSupabaseStore(credentials, async url => {
    const cursor = Number(url.searchParams.get('seq').slice(3));
    return Response.json(journal.filter(row=>row.seq>cursor));
  });
  const shouldNotPoll = t.mock.fn();
  const app = await createRadarServer({store,
    env:{GOOGLE_LIVE_ENABLED:'true',X_PAID_COLLECTION_ENABLED:'true',X_BEARER_TOKEN:'fixture'},
    readGoogle:shouldNotPoll, googleLocations:[{id:'CA-ON',country:'CA',name:'Ontario',kind:'province'}],
    xClient:{fetchLocations:shouldNotPoll}
  });
  try {
    app.server.emit('listening');
    const result = await new Promise(resolve=>{
      app.server.emit('request',{method:'GET',url:'/api/live',headers:{host:'localhost'}},{
        writeHead(code){assert.equal(code,200);}, end(body){resolve(JSON.parse(body));}
      });
    });
    assert.equal(result.status.google.state,'ready');
    assert.equal(result.latestFeeds[0].rows[0].title,'Aurora');
    await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(shouldNotPoll.mock.callCount(),0);
  } finally {await app.close();}
});
