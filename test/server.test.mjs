import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createRadarServer } from '../server/main.mjs';
import { RadarStore, topicId } from '../server/store.mjs';
import { GOOGLE_LOCATIONS } from '../server/google.mjs';
import { mergeLiveDelta, unpackLiveReport } from '../public/observation-wire.mjs';

const city = { id: 'x-toronto', name: 'Toronto', country: 'CA', kind: 'city', lat: 43.65, lon: -79.38 };
const firstStory = 'Northern lights';
const secondStory = 'World Cup draw';
const timestamp = '2026-12-01T15:00:00.000Z';

async function journal(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'trends-radar-test-'));
  t.after(async () => {
    for (const name of await readdir(directory)) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) await unlink(path.join(directory, name));
    }
    await rmdir(directory);
  });
  return new RadarStore(directory);
}

// Exercise the real scheduler and HTTP routes without opening a socket.
async function start(store, env, xClient, googleLocations = [], readGoogle) {
  const app = await createRadarServer({ store, env, xClient, googleLocations, readGoogle });
  app.server.emit('listening');
  function get(url, headers = {}) {
    return new Promise(resolve => {
      let status;
      app.server.emit('request', { method: 'GET', headers: { host: 'localhost', ...headers }, url }, {
        writeHead(code) { status = code; },
        end(body) { resolve({ status, body: JSON.parse(body) }); }
      });
    });
  }
  return { get, close: app.close };
}

const postUrl = title => '/api/x/posts?topic=' + encodeURIComponent(topicId(title));

test('live refresh skips the report until a journal event arrives, including events with the same timestamp', async t => {
  const store = await journal(t);
  const app = await start(store, {}, {});
  t.after(app.close);
  const report = t.mock.method(store, 'report');
  const feed = { type: 'feed', source: 'x', locationId: city.id, time: timestamp };
  await store.record({ ...feed, rows: [{ title: firstStory }] });
  const first = (await app.get('/api/live')).body;
  const since = '/api/live?since=' + encodeURIComponent(first.revision);
  const same = (await app.get(since)).body;
  assert.equal(same.unchanged, true);
  assert.equal(same.revision, first.revision);
  assert.ok(same.status.x);
  assert.equal(same.observations, undefined);
  assert.equal(report.mock.callCount(), 1);
  await store.record({ ...feed, rows: [{ title: secondStory }] });
  const changed = (await app.get(since)).body;
  assert.notEqual(changed.revision, first.revision);
  assert.equal(changed.latestFeeds[0].rows[0].title, secondStory);
  assert.equal(report.mock.callCount(), 2);
});

test('compact live transport preserves first sightings and full latest lists across sources', async t => {
  const store = await journal(t);
  const google = GOOGLE_LOCATIONS[0];
  const app = await start(store, {}, {}, [google]);
  t.after(app.close);
  const rows = [{ title: firstStory, url: 'https://example.org/story' }, { title: secondStory }];
  await store.record({ type: 'feed', source: 'google', locationId: google.id, time: timestamp, rows });
  await store.record({ type: 'feed', source: 'x', locationId: city.id, time: timestamp, rows });
  const full = (await app.get('/api/live')).body;
  const compact = (await app.get('/api/live', { 'x-radar-format': 'compact' })).body;
  assert.equal(compact.observations, undefined);
  assert.deepEqual(compact.firstSightings.times, [timestamp]);
  assert.equal(compact.firstSightings.feeds.length, 2);
  const decoded = unpackLiveReport(compact);
  assert.deepEqual(decoded.observations, full.observations.map(({topicId, locationId, source, time}) =>
    ({topicId, locationId, source, time})));
  assert.deepEqual(decoded.latestFeeds, full.latestFeeds);
  assert.equal(decoded.revision, full.revision);
  assert.equal(unpackLiveReport(full), full);
});

test('compact live delta transfers only newly changed sightings and merges cleanly', async t => {
  const store = await journal(t);
  const google = GOOGLE_LOCATIONS[0];
  const app = await start(store, {}, {}, [google]);
  t.after(app.close);
  await store.record({ type: 'feed', source: 'google', locationId: google.id, time: timestamp, rows: [{ title: firstStory }] });
  const initial = unpackLiveReport((await app.get('/api/live', { 'x-radar-format': 'compact' })).body);
  const later = '2026-12-01T15:15:00.000Z';
  await store.record({ type: 'feed', source: 'google', locationId: google.id, time: later, rows: [{ title: firstStory }, { title: secondStory }] });
  const delta = (await app.get('/api/live?since=' + encodeURIComponent(initial.revision) + '&delta=1', { 'x-radar-format': 'compact' })).body;
  assert.equal(delta.delta, true);
  assert.equal(delta.baseRevision, initial.revision);
  assert.equal(delta.firstSightings.entries.length, 1);
  const merged = mergeLiveDelta(initial, delta);
  const freshFull = unpackLiveReport((await app.get('/api/live', { 'x-radar-format': 'compact' })).body);
  assert.deepEqual(merged.observations, freshFull.observations);
  assert.deepEqual(merged.topics, freshFull.topics);
  assert.deepEqual(merged.latestFeeds, freshFull.latestFeeds);
  assert.equal(merged.revision, freshFull.revision);
  assert.equal(mergeLiveDelta({ ...initial, revision: 'stale' }, delta), null);
});

test('paid polling and post lookups require both explicit opt-in and a bearer token', async t => {
  const store = await journal(t);
  await store.record({ type: 'feed', source: 'x', locationId: city.id, time: timestamp, rows: [{ title: firstStory }] });
  const calls = t.mock.fn();
  const client = { fetchLocations: calls, fetchTrends: calls, fetchPosts: calls };
  for (const [env, expected] of [
    [{}, 'off'],
    [{ X_BEARER_TOKEN: 'test' }, 'off'],
    [{ X_PAID_COLLECTION_ENABLED: 'true' }, 'needs-key']
  ]) {
    const app = await start(store, env, client);
    try {
      const { body } = await app.get('/api/status');
      assert.equal(body.x.state, expected);
      assert.equal(body.x.nextPollAt, null);
      assert.equal((await app.get(postUrl(firstStory))).status, 503);
      await delay(5);
    } finally {
      await app.close();
    }
  }
  assert.equal(calls.mock.callCount(), 0);
});

test('X polls trends only and concurrent topic clicks share a capped post search', async t => {
  const store = await journal(t);
  const pending = Promise.withResolvers();
  let secondAttempts = 0;
  const client = {
    fetchLocations: t.mock.fn(async () => [city]),
    fetchTrends: t.mock.fn(async () => [{ title: '#NorthernLights' }, { title: '#WorldCupDraw' }]),
    fetchPosts: t.mock.fn(async title => {
      if (title === '#NorthernLights') return pending.promise;
      assert.equal(title, '#WorldCupDraw');
      if (++secondAttempts === 1) throw Object.assign(new Error('Temporary fixture failure'), { status: 502 });
      return [];
    })
  };
  const env = { X_PAID_COLLECTION_ENABLED: 'true', X_BEARER_TOKEN: 'test' };
  const app = await start(store, env, client);
  try {
    const deadline = Date.now() + 5000;
    while (!(await app.get('/api/status')).body.x.lastCompletedAt) {
      assert.ok(Date.now() < deadline, 'first city poll completed');
      await delay(10);
    }
    const { body } = await app.get('/api/live');
    assert.equal(body.topics.length, 2);
    assert.equal(body.status.x.intervalMinutes, 60);
    assert.equal(client.fetchTrends.mock.callCount(), 1);
    assert.equal((await app.get(postUrl('Never collected'))).status, 404);
    assert.equal(client.fetchPosts.mock.callCount(), 0);

    const clicks = [app.get(postUrl(firstStory)), app.get(postUrl(firstStory))];
    pending.resolve(Array.from({ length: 12 }, (_, index) => ({ id: String(index), text: 'Fixture post',
      place:{id:'toronto',name:'Toronto',full_name:'Toronto, Ontario',country_code:'CA',place_type:'city'},
      createdAt:new Date(Date.now()-60_000).toISOString() })));
    const [first, overlap] = await Promise.all(clicks);
    assert.equal(first.body.posts.length, 10);
    assert.equal(first.body.cached, false);
    assert.equal(overlap.body.cached, true);
    assert.deepEqual((await app.get(postUrl(firstStory))).body, overlap.body);
    assert.equal(client.fetchPosts.mock.callCount(), 1);

    assert.equal((await app.get(postUrl(secondStory))).status, 502);
    const retried = await app.get(postUrl(secondStory));
    assert.deepEqual(retried.body.posts, []);
    assert.equal(retried.body.cached, false);
    assert.equal((await app.get(postUrl(secondStory))).body.cached, true);
    assert.equal(secondAttempts, 2);
  } finally {
    await app.close();
  }
  const restarted = await start(new RadarStore(store.directory), env, client);
  try {
    assert.ok((await restarted.get('/api/status')).body.x.nextPollAt > new Date().toISOString());
    await delay(5);
    assert.equal(client.fetchTrends.mock.callCount(), 1);
  } finally {
    await restarted.close();
  }
});

test('restart preserves first sightings for each source and keeps empty and failed feeds distinct', async t => {
  const store = await journal(t);
  const later = '2026-12-01T16:00:00.000Z';
  await store.record({ type: 'feed', source: 'google', locationId: 'CA', time: timestamp,
    rows: [{ title: firstStory }, { title: secondStory }] });
  await store.record({ type: 'feed', source: 'google', locationId: 'CA', time: later,
    rows: [{ title: secondStory }, { title: firstStory }] });
  await store.record({ type: 'feed', source: 'x', locationId: city.id, time: later,
    rows: [{ title: '#NorthernLights' }, { title: '#WorldCupDraw' }] });
  await store.record({ type: 'feed', source: 'google', locationId: 'US', time: later, rows: [] });
  await store.record({ type: 'feed', source: 'google', locationId: 'CA-ON', time: later, error: 'Fixture unavailable' });
  const recovered = new RadarStore(store.directory);
  await recovered.load();
  const saved = recovered.report();
  assert.deepEqual(saved, store.report());
  assert.equal(saved.topics.length, 2);
  assert.equal(saved.observations.length, 4);
  for (const [index, title] of [firstStory, secondStory].entries()) {
    const events = saved.observations.filter(observation => observation.topicId === topicId(title));
    assert.deepEqual(events.map(({ source, time, rank }) => [source, time, rank]), [
      ['google', timestamp, index + 1], ['x', later, index + 1]
    ]);
  }
  const empty = saved.availability.find(item => item.locationId === 'US');
  const failed = saved.availability.find(item => item.locationId === 'CA-ON');
  assert.deepEqual([empty.state, empty.count, empty.lastSuccessAt], ['ok', 0, later]);
  assert.deepEqual([failed.state, failed.count, failed.lastSuccessAt], ['error', null, null]);
});


test('latest place lists retain rank and last success while replay retains first observations', async t => {
  const store = await journal(t);
  const first = '2026-12-01T14:00:00.000Z';
  const later = '2026-12-01T14:15:00.000Z';
  const failed = '2026-12-01T14:30:00.000Z';
  const google = {type:'feed', source:'google', locationId:'CA'};
  await store.record({...google, time:first, rows:[{title:firstStory}, {title:secondStory}]});
  await store.record({...google, time:later, rows:[{title:secondStory, searchVolume:'500+'}]});
  await store.record({...google, time:failed, error:'Latest poll failed'});
  await store.record({...google, locationId:'CA-ON', time:later, rows:[]});
  await store.record({...google, locationId:'CA-QC', time:later, error:'Unavailable'});
  await store.record({type:'feed', source:'x', locationId:'x-ca', time:first, rows:[{title:'#NorthernLights', tweetCount:42}]});
  const reopened = await start(new RadarStore(store.directory), {}, {}, GOOGLE_LOCATIONS);
  try {
    const {body} = await reopened.get('/api/live');
    const latest = id => body.latestFeeds.find(entry => entry.locationId === id);
    assert.deepEqual(latest('CA'), {source:'google', locationId:'CA', time:later, rows:[
      {topicId:topicId(secondStory), title:secondStory, rank:1, searchVolume:'500+'},
    ]});
    const firstAppearance = body.observations.find(e => e.locationId==='CA' && e.topicId===topicId(secondStory));
    assert.equal(firstAppearance.time, first);
    assert.equal(firstAppearance.rank, 2);
    assert.equal(latest('x-ca').rows[0].tweetCount, 42);
    assert.equal(latest('x-ca').rows[0].topicId, topicId(firstStory));
    assert.deepEqual(latest('CA-ON').rows, []);
    assert.equal(latest('CA-QC'), undefined);
    assert.equal(latest('CA-AB'), undefined);
    const health = id => body.availability.find(entry => entry.locationId === id);
    assert.deepEqual([health('CA').state,health('CA').lastSuccessAt,health('CA').lastAttemptAt], ['error',later,failed]);
    assert.equal(health('CA-QC').state, 'error');
    assert.equal(health('CA-AB'), undefined);
  } finally { await reopened.close(); }
});

test('unverified X coverage can be browsed offline without adding Halifax or misclassifying legacy directories', async t => {
  const store = await journal(t);
  const calls = t.mock.fn();
  const api = await start(store, {}, {fetchLocations:calls, fetchTrends:calls, fetchPosts:calls});
  try {
    const places = async () => (await api.get('/api/live')).body.locations;
    const all = await places();
    assert.equal(all.length, 23);
    assert.ok(all.every(p => p.directoryStatus==='unverified'));
    assert.equal(all.find(p => p.id==='x-toronto').regionId,'CA-ON');
    assert.ok(!all.some(p => p.id==='x-halifax'));
    await store.record({type:'directory', time:timestamp, locations:[city]});
    const legacy = await places();
    assert.equal(legacy.find(p => p.id==='x-ca').directoryStatus,'unverified');
    assert.equal(legacy.find(p => p.id==='x-toronto').directoryStatus,'verified');
    assert.equal(legacy.find(p => p.id==='x-ottawa').directoryStatus,'unsupported');
    await store.record({type:'directory', time:timestamp, includesCountries:true, locations:[city]});
    assert.equal((await places()).find(p => p.id==='x-ca').directoryStatus,'unsupported');
    await store.record({type:'directory', time:timestamp, includesCountries:true, method:'feed-response', complete:false, locations:[city]});
    const fallback = await places();
    assert.equal(fallback.find(p => p.id==='x-ca').directoryStatus,'unverified');
    assert.equal(fallback.find(p => p.id==='x-toronto').directoryStatus,'verified');
    assert.equal(calls.mock.callCount(),0);
  } finally { await api.close(); }
});


test('older metros stay in the journal and are excluded from Live, Replay and collector status', async t => {
  const store = await journal(t);
  const caTime = '2026-12-01T15:00:01.000Z';
  const excludedTime = '2026-12-01T15:00:02.000Z';
  const skippedError = 'Failure in a removed market';
  const oldTopic = 'Exclusive to a removed market';
  const shared = 'Still visible on X';
  const journalPath = path.join(store.directory, '2026-12-01.jsonl');
  const configured = GOOGLE_LOCATIONS.length;
  const api = await start(store, {}, {}, GOOGLE_LOCATIONS);

  async function verify(instance) {
    const {body} = await instance.get('/api/live');
    assert.equal(body.locations.filter(l=>l.source==='google' && l.kind==='metro').length,13);
    assert.equal(body.locations.some(l=>l.id==='512'),false);
    for (const field of ['observations','latestFeeds','availability']) {
      assert.equal(body[field].some(row=>row.locationId==='512' || row.locationId==='500'),false,field);
    }
    assert.deepEqual(new Set(body.topics.map(topic=>topic.id)),new Set([topicId(firstStory),topicId(shared)]));
    assert.equal(body.latestFeeds.find(feed=>feed.locationId==='803').rows[0].title,firstStory);
    assert.deepEqual(body.observations.filter(row=>row.topicId===topicId(shared)).map(row=>row.source),['x']);
    const status = (await instance.get('/api/status')).body.google;
    assert.equal(status.locationCount,configured);
    assert.equal(status.successfulLocations,1);
    assert.equal(status.failedLocations,0);
    assert.equal(status.skippedLocations,configured-1);
    assert.equal(status.lastSuccessAt,caTime);
    assert.equal(status.lastError,null);
    assert.equal(JSON.stringify(body).includes(oldTopic),false);
  }

  try {
    await store.record({type:'cycle',source:'google', startedAt:timestamp, time:timestamp, state:'waiting'});
    await store.record({type:'feed',source:'google',locationId:'803',time:caTime,rows:[{title:firstStory}]});
    await store.record({type:'feed',source:'google',locationId:'512',time:excludedTime,rows:[{title:oldTopic},{title:shared}]});
    await store.record({type:'feed',source:'google',locationId:'500',time:excludedTime,error:skippedError});
    await store.record({type:'feed',source:'x',locationId:city.id,time:excludedTime,rows:[{title:shared}]});
    await store.record({type:'cycle',source:'google',time:excludedTime, startedAt:timestamp, completedAt:excludedTime,
      state:'partial',ok:2,failed:1,skipped:273,error:skippedError});
    await verify(api);
  } finally { await api.close(); }

  const original = await readFile(journalPath);
  const restarted = await start(new RadarStore(store.directory), {}, {}, GOOGLE_LOCATIONS);
  try { await verify(restarted); } finally { await restarted.close(); }
  assert.deepEqual(await readFile(journalPath),original);
  assert.ok(original.toString().includes(oldTopic));
});

test('scheduled Google collection uses the shared demo catalog and no other metro feeds', async t => {
  const store = await journal(t);
  const readGoogle = t.mock.fn(async () => []);
  const app = await start(store, {GOOGLE_LIVE_ENABLED:'true'}, {}, GOOGLE_LOCATIONS, readGoogle);
  try {
    const deadline = Date.now()+5000;
    while (!(await app.get('/api/status')).body.google.lastCompletedAt) {
      assert.ok(Date.now()<deadline,'Google polling completed');
      await delay(10);
    }
    const polled = readGoogle.mock.calls.map(call=>call.arguments[0]);
    assert.deepEqual(new Set(polled.map(place=>place.id)), new Set(GOOGLE_LOCATIONS.map(place=>place.id)));
    assert.equal(polled.filter(place=>place.kind==='metro').length,13);
    assert.equal(polled.some(place=>place.id==='512'),false);
    const status = (await app.get('/api/status')).body.google;
    assert.equal(status.successfulLocations,GOOGLE_LOCATIONS.length);
    assert.equal(status.skippedLocations,0);
  } finally { await app.close(); }
});

test('demo archive mode exposes archive metadata, reports archived status, and blocks paid X post fetches', async t => {
  const store = await journal(t);
  const xClient = { fetchPosts: () => assert.fail('archive mode must not call paid X search') };
  const archiveEnv = {
    RADAR_DEMO_ARCHIVE: 'true',
    RADAR_DEMO_ARCHIVE_LABEL: 'Dec 5–12, 2026',
    RADAR_DEMO_ARCHIVE_START: '2026-12-05T08:58:23.033Z',
    RADAR_DEMO_ARCHIVE_END: '2026-12-12T07:55:01.894Z',
    RADAR_DEMO_ARCHIVE_START_DAY: '2026-12-04',
    RADAR_DEMO_ARCHIVE_END_DAY: '2026-12-12',
    RADAR_DEMO_ARCHIVE_NEWS_DAY: '2026-12-11',
    X_PAID_COLLECTION_ENABLED: 'false'
  };
  const app = await start(store, archiveEnv, xClient, [GOOGLE_LOCATIONS[0]]);
  t.after(app.close);
  await store.record({ type: 'directory', time: timestamp, includesCountries: true, locations: [city], complete: true });
  await store.record({ type: 'feed', source: 'google', locationId: GOOGLE_LOCATIONS[0].id, time: timestamp, rows: [{ title: firstStory }] });
  await store.record({ type: 'feed', source: 'x', locationId: city.id, time: timestamp, rows: [{ title: firstStory }] });
  const live = (await app.get('/api/live')).body;
  assert.equal(live.archive.frozen, true);
  assert.equal(live.archive.label, 'Dec 5–12, 2026');
  assert.equal(live.archive.defaultNewsDay, '2026-12-11');
  assert.equal(live.status.google.state, 'archived');
  assert.equal(live.status.x.state, 'archived');
  const status = (await app.get('/api/status')).body;
  assert.equal(status.archive.frozen, true);
  assert.equal(status.google.state, 'archived');
  assert.equal(status.x.state, 'archived');
  const posts = await app.get(postUrl(firstStory) + '&placeId=' + encodeURIComponent(city.id) + '&observedAt=' + encodeURIComponent(timestamp));
  assert.equal(posts.status, 200);
  assert.deepEqual(posts.body.posts, []);
  assert.equal(posts.body.cached, false);

  store.externalScheduler = true;
  store.refresh = async () => {};
  const cloudStatus = (await app.get('/api/status')).body;
  assert.equal(cloudStatus.google.state, 'archived');
  assert.equal(cloudStatus.x.state, 'archived');
});
