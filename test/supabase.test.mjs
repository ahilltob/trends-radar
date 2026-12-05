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

const reader = {
  SUPABASE_URL:'https://radar.example',
  SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',
  RADAR_READ_TOKEN:'r'.repeat(43)
};

test('scoped cloud reader can only call the paginated read RPC, even if another key is present', async () => {
  const cursors = [];
  const store = createSupabaseStore({...credentials,...reader}, async (url, options) => {
    assert.equal(url.pathname, '/rest/v1/rpc/read_trends_radar_page');
    assert.equal(url.search, '');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.apikey, reader.SUPABASE_PUBLISHABLE_KEY);
    assert.equal(options.headers['x-radar-read-token'], reader.RADAR_READ_TOKEN);
    assert.equal(options.headers.Authorization, undefined);
    const params = JSON.parse(options.body);
    assert.equal(params.through_seq, null);
    cursors.push(params.after_seq);
    return Response.json({through:7, cursors:[], rows:params.after_seq === 0 ? [[7,event]] : []});
  });
  await store.load();
  await store.refresh(true);
  assert.equal(store.report().latestFeeds[0].rows[0].title, 'Aurora');
  await assert.rejects(store.record(event), /read-only/);
  assert.deepEqual(cursors, [0,7]);
});

test('partial or rejected reader credentials never fall back to privileged access', async () => {
  assert.throws(()=>createSupabaseStore({...credentials,RADAR_READ_TOKEN:reader.RADAR_READ_TOKEN}),/together/);
  assert.throws(()=>createSupabaseStore({...reader,RADAR_READ_TOKEN:'short'}),/format/);
  assert.throws(()=>createSupabaseStore({...reader,SUPABASE_PUBLISHABLE_KEY:credentials.SUPABASE_SECRET_KEY}),/publishable/);
  const calls = [];
  const store = createSupabaseStore(reader, async url=>{
    calls.push(url.pathname);
    return new Response('Upstream echo: ' + reader.RADAR_READ_TOKEN,{status:403});
  });
  await assert.rejects(store.load(), error=>error.message.includes('403') && !error.message.includes(reader.RADAR_READ_TOKEN));
  assert.deepEqual(calls, ['/rest/v1/rpc/read_trends_radar_page']);
});

test('cold reader fetches concurrent pages against one committed revision, including sparse sequences', async () => {
  const rows = Array.from({length:5_890}, (_,i) => [7 + 3*i, {
    ...event, time:new Date(i*1000).toISOString()
  }]);
  let active = 0, maxActive = 0;
  const calls = [];
  const store = createSupabaseStore(reader, async (_url, options) => {
    const {after_seq:after, through_seq:through} = JSON.parse(options.body);
    const end = through ?? rows.at(-1)[0];
    const visible = rows.filter(([id]) => id > after && id <= end);
    const cursors = through === null ? visible.filter((_,i) => i%1000 === 999 && i+1 < visible.length).map(row=>row[0]) : [];
    calls.push([after,through]);
    if (calls.length === 1) rows.push([end+3,{...event,time:new Date(6_000_000).toISOString()}]);
    maxActive = Math.max(maxActive, ++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    return Response.json({through:end, cursors, rows:visible.slice(0,1000)});
  });
  await store.load();
  assert.equal(calls.length,6);
  assert.equal(maxActive,5);
  assert.equal(store.rankHistory.sequence,5890);
  assert.equal(store.cursor,rows.at(-2)[0]);
  await store.refresh(true);
  assert.equal(store.rankHistory.sequence,5891);
  assert.equal(store.cursor,rows.at(-1)[0]);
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
