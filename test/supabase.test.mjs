import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseStore, supabaseConfigured } from '../server/supabase.mjs';
import { createRadarServer } from '../server/main.mjs';
import { RadarStore, topicId } from '../server/store.mjs';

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

test('the live checkpoint preserves archived sightings, alias ties, and health across a later failed poll', async () => {
  const earlier = '2026-12-05T06:00:00Z', later = '2026-12-05T07:00:00Z';
  const feed = (at, rows) => ({type:'feed',source:'google',locationId:'CA',time:at,rows});
  const journal = [
    feed(later,[{title:'#SnowStorm'}]),
    feed(earlier,[{title:'Snow Storm',searchVolume:25},{title:'Archived only'}]),
    feed(earlier,[{title:'#SnowStorm',searchVolume:10}]),
    feed(later,[{title:'Current',url:'https://example.org/current'}]),
    {type:'feed',source:'google',locationId:'CA',time:'2026-12-05T08:00:00Z',error:'Feed unavailable'}
  ];
  const dirs = {type:'directory',time:earlier,locations:[{id:'x-toronto',kind:'city'}]};
  const cycle = {type:'cycle',source:'google',time:earlier,completedAt:earlier,state:'ready'};
  const collecting = {type:'cycle',source:'google',time:later,state:'waiting'};
  const sightings = [
    ['google','CA','#SnowStorm',earlier,3,1,{searchVolume:10},1,1],
    ['google','CA','Snow Storm',earlier,2,1,{searchVolume:25},2,1],
    ['google','CA','Archived only',earlier,2,2,{},2,2],
    ['google','CA','Current',later,4,1,{url:'https://example.org/current'},4,1]
  ];
  const snapshot = {through:100, sightings:[],
    feeds:[[4,journal[3]],[5,journal[4]]],directories:[[6,dirs]],cycles:[[7,cycle],[8,collecting]]
  };
  const expected = new RadarStore(undefined,{trackRanks:false});
  for (const event of [...journal,dirs,cycle,collecting]) expected.apply(event);
  const tail = feed('2026-12-05T09:00:00Z',[]);
  const requests = [];
  const store = createSupabaseStore(reader, async (url, options) => {
    const rpc = url.pathname.split('/').at(-1);
    const body = JSON.parse(options.body);
    requests.push([rpc, body]);
    if (rpc === 'read_trends_radar_live_snapshot') return Response.json(snapshot);
    if (rpc === 'read_trends_radar_live_sightings') {
      const page = body.p_after_seq === 0
        ? {through:100, sightings:sightings.slice(0,2), next:[2,1]}
        : {through:100, sightings:sightings.slice(2), next:null};
      return Response.json(page);
    }
    return Response.json({through:111,cursors:[],rows:[[111,tail]]});
  }, {trackRanks:false,liveSnapshot:'live'});
  await Promise.all([store.load(),store.load()]);
  assert.deepEqual(store.report(),expected.report());
  assert.deepEqual(store.cycles,expected.cycles);
  assert.deepEqual(store.currentXLocations,expected.currentXLocations);
  expected.apply(tail);
  await store.refresh(true);
  assert.deepEqual(store.report(),expected.report());
  assert.deepEqual(requests,[
    ['read_trends_radar_live_snapshot',{include_sightings:false}],
    ['read_trends_radar_live_sightings',{p_through:100,p_after_seq:0,p_after_pos:2147483647,p_until_seq:100}],
    ['read_trends_radar_live_sightings',{p_through:100,p_after_seq:2,p_after_pos:1,p_until_seq:100}],
    ['read_trends_radar_page',{after_seq:100,through_seq:null}]
  ]);
});

test('live snapshot retries transient timeouts and catches up via delta after idle', async () => {
  const earlier = '2026-12-05T06:00:00Z', later = '2026-12-05T07:00:00Z';
  const calls = [];
  let failNext = true;
  const store = createSupabaseStore(reader, async (url, options) => {
    const rpc = url.pathname.split('/').at(-1);
    const body = JSON.parse(options.body);
    calls.push([rpc, body]);
    if (rpc === 'read_trends_radar_live_sightings' && failNext) {
      failNext = false;
      return Response.json({code:'57014'}, {status:500});
    }
    if (rpc === 'read_trends_radar_live_snapshot') {
      return Response.json({through:10, directories:[], cycles:[],
        feeds:[[10,{type:'feed',source:'google',locationId:'CA',time:earlier,rows:[{title:'Aurora'}]}]]});
    }
    if (rpc === 'read_trends_radar_live_sightings') {
      return Response.json({through:10, next:null, sightings:[['google','CA','Aurora',earlier,10,1,{},10,1]]});
    }
    if (rpc === 'read_trends_radar_live_delta') {
      return Response.json({through:12, unchanged:false, truncated:false, directories:[], cycles:[],
        feeds:[[12,{type:'feed',source:'google',locationId:'CA',time:later,rows:[{title:'Aurora'},{title:'Comet'}]}]],
        sightings:[['google','CA','Comet',later,12,2,{},12,2]]});
    }
    throw new Error('Unexpected RPC ' + rpc);
  }, {trackRanks:false,liveSnapshot:'live'});
  await store.load();
  assert.equal(store.cursor, 10);
  // Simulate > 5 min idle: refresh should use live delta rather than re-reading all sightings.
  store.refreshedAt = Date.now() - 400_000;
  await store.refresh(true);
  assert.equal(store.cursor, 12);
  assert.deepEqual(store.report().topics.map(t=>t.title), ['Aurora','Comet']);
  assert.deepEqual(calls.map(([rpc])=>rpc), [
    'read_trends_radar_live_snapshot',
    'read_trends_radar_live_sightings',
    'read_trends_radar_live_sightings',
    'read_trends_radar_live_delta'
  ]);
});

test('database-backed replay filters fold collisions, paginates cursors, and validates inputs', async () => {
  const targetId = topicId('Northern Lights');
  const calls = [];
  let retryOnce = true;
  const store = createSupabaseStore(reader, async (url, options) => {
    const rpc = url.pathname.split('/').at(-1);
    const body = JSON.parse(options.body);
    calls.push([rpc, body]);
    if (rpc === 'read_trends_radar_replay_titles') {
      return Response.json(['Northern Lights', '#NorthernLights', 'NorthernLightsExtra']);
    }
    if (rpc === 'read_trends_radar_replay_page') {
      if (retryOnce) {
        retryOnce = false;
        return Response.json({code:'57014'}, {status:500});
      }
      if (body.p_revision === 999) return Response.json({code:'22023'}, {status:400});
      if (!body.p_after_source) {
        return Response.json({
          revision:50,
          feeds:[{source:'google',locationId:'CA',snapshots:[{time,rank:1,total:10}]}],
          next:['google','CA',time,40]
        });
      }
      return Response.json({
        revision:50,
        feeds:[{source:'x',locationId:'x-ca',snapshots:[{time,rank:2,total:20}]}],
        next:null
      });
    }
    throw new Error('Unexpected RPC ' + rpc);
  }, {trackRanks:false, replayFromDatabase:true});

  assert.deepEqual(await store.readReplayPage('not-a-live-id', new Set(['CA'])), {notFound:true});
  assert.deepEqual(await store.readReplayPage(targetId, new Set(['CA']), 'bad-cursor'), {invalidCursor:true});

  const p1 = await store.readReplayPage(targetId, new Set(['CA']), null);
  assert.equal(p1.topicId, targetId);
  assert.equal(p1.feeds.length, 1);
  assert.ok(p1.nextCursor?.startsWith('db:'));
  assert.deepEqual(calls[1][1].p_titles, ['Northern Lights', '#NorthernLights']);

  const p2 = await store.readReplayPage(targetId, new Set(['CA']), p1.nextCursor);
  assert.equal(p2.nextCursor, null);
  assert.equal(p2.feeds[0].locationId, 'x-ca');

  const futureCursor = 'db:' + Buffer.from(JSON.stringify([999,'google','CA',time,40])).toString('base64url');
  assert.deepEqual(await store.readReplayPage(targetId, new Set(['CA']), futureCursor), {invalidCursor:true});
});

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
  await assert.rejects(store.load(), error => error.status === 403 && error.code === undefined &&
    !error.message.includes(reader.RADAR_READ_TOKEN));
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
  await Promise.all([store.load(), store.load()]);
  assert.equal(calls.length,6);
  assert.equal(maxActive,2);
  assert.equal(store.rankHistory.sequence,5890);
  assert.equal(store.cursor,rows.at(-2)[0]);
  await store.refresh(true);
  assert.equal(store.rankHistory.sequence,5891);
  assert.equal(store.cursor,rows.at(-1)[0]);
});

test('an initial SQL timeout retries the scoped read without changing its parameters', async () => {
  const calls = [];
  const store = createSupabaseStore(reader, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) return Response.json({code:'57014'}, {status:500});
    return Response.json({through:7, cursors:[], rows:[[7,event]]});
  });
  await store.load();
  assert.deepEqual(calls, Array(2).fill({after_seq:0, through_seq:null}));
  assert.equal(store.eventsApplied, 1);
});

test('concurrent pages share a retry budget and a later refresh resumes at the last complete page', async () => {
  const calls = [];
  let recovered = false;
  const store = createSupabaseStore(reader, async (_url, options) => {
    const {after_seq:after, through_seq:through} = JSON.parse(options.body);
    calls.push([after, through]);
    if (after === 1 || after === 2) {
      if (calls.filter(([cursor]) => cursor === after).length === 1) {
        if (after === 1) throw new Error('Dropped connection');
        return new Response(null, {status:503});
      }
    }
    if (after === 4 && !recovered) return Response.json({code:'57014'}, {status:500});
    const cursors = through === null ? [1,2,3,4,5].filter(cursor => cursor > after) : [];
    return Response.json({through:6, cursors, rows:[[after + 1,event]]});
  });
  await assert.rejects(store.load(), {status:500, code:'57014'});
  assert.deepEqual(calls.map(([after]) => after).sort(), [0,1,1,2,2,3,4]);
  assert.equal(store.cursor, 4);
  assert.equal(store.eventsApplied, 4);
  recovered = true;
  await store.refresh(true);
  assert.deepEqual(calls.slice(-2), [[4,null], [5,6]]);
  assert.equal(store.eventsApplied, 6);
});

test('an incomplete page does not advance the resume cursor', async () => {
  const store = createSupabaseStore(reader, async () => Response.json({through:7, cursors:[], rows:[[4,event]]}));
  await assert.rejects(store.load(), /Incomplete/);
  assert.equal(store.cursor, 0);
  assert.equal(store.eventsApplied, 0);
});

test('an ambiguous append response is never automatically retried', async () => {
  let calls = 0;
  const store = createSupabaseStore(credentials, async () => {
    calls++;
    return new Response(null, {status:503});
  });
  await assert.rejects(store.record(event), /HTTP 503/);
  assert.equal(calls, 1);
});

test('transport errors carry a fixed diagnostic code and omit upstream details', async () => {
  const store = createSupabaseStore(reader, async () => { throw new Error(reader.RADAR_READ_TOKEN); });
  await assert.rejects(store.request('rpc/read_trends_radar_page'), error => error.code === 'NETWORK' &&
    error.status === undefined && !error.message.includes(reader.RADAR_READ_TOKEN));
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
