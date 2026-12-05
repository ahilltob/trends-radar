import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRadarServer } from '../server/main.mjs';
import { RadarStore, topicId } from '../server/store.mjs';

const stamp = hour => new Date(Date.UTC(2026, 11, 5, hour)).toISOString();
const topic = topicId('Northern Lights');
function feed(hour, titles, source = 'google', locationId = 'CA') {
  return {type:'feed', source, locationId, time:stamp(hour),
    ...(titles ? {rows:titles.map(title => ({title}))} : {error:'Unavailable'})};
}

test('replay reads historic positions, exits and recoveries from the saved journal', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'radar-replay-'));
  t.after(() => rm(dir, {force:true, recursive:true}));
  const archive = new RadarStore(dir);
  for (const event of [
    feed(1, ['Unrelated']), feed(3, ['Other', '#NorthernLights']),
    feed(2, ['Other', 'Else', 'Northern Lights']), feed(4, null),
    feed(5, []), feed(6, ['Else']), feed(7, null), feed(8, ['Northern Lights', '#NorthernLights']),
    feed(2, ['Northern Lights'], 'google', 'retired-metro'),
    feed(1, ['Northern Lights'], 'x', 'x-toronto')
  ]) await archive.record(event);
  const app = await createRadarServer({env:{}, store:new RadarStore(dir), googleLocations:[{id:'CA'}]});
  t.after(() => app.close());
  async function get(url) {
    let status, body;
    await app.handle({method:'GET', url, headers:{}}, {
      writeHead(code) { status = code; },
      end(data) { body = JSON.parse(data); }
    });
    return {status,body};
  }
  const response = await get('/api/replay?topic=' + topic);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.feeds.map(x=>x.locationId), ['CA','x-toronto']);
  assert.deepEqual(response.body.feeds[0].snapshots, [
    {time:stamp(1),rank:null,total:1}, {time:stamp(2),rank:3,total:3},
    {time:stamp(3),rank:2,total:2}, {time:stamp(4),rank:2,total:2,error:true},
    {time:stamp(5),rank:null,total:0}, {time:stamp(6),rank:null,total:1},
    {time:stamp(7),rank:null,total:1,error:true}, {time:stamp(8),rank:1,total:2}
  ]);
  assert.equal(response.body.nextCursor, null);
  assert.equal((await get('/api/replay?topic=unknown')).status, 404);
  assert.equal((await get('/api/replay?topic=' + topic + '&cursor=oops')).status, 400);
});

test('paged ranks keep their revision, order and feed scope across concurrent tail reads', () => {
  const store = new RadarStore();
  const locations = new Set(['CA','CA-ON']);
  for (const [hour, titles] of [[1,['Northern Lights']], [2,['Else','Northern Lights']], [3,null], [4,null]]) {
    store.apply(feed(hour,titles));
  }
  const selected = store.topics.get(topic);
  const page = cursor => store.rankHistory.page(selected, locations, cursor, 2);
  const first = page(null);
  assert.deepEqual(first.feeds[0].snapshots.map(x=>x.time), [stamp(1),stamp(2)]);
  assert.ok(first.nextCursor);
  store.apply(feed(0,['Other']));
  store.apply(feed(0,['Northern Lights'], 'google','CA-ON'));
  const second = page(first.nextCursor);
  assert.deepEqual(second.feeds[0].snapshots, [
    {time:stamp(3),rank:2,total:2,error:true}, {time:stamp(4),rank:2,total:2,error:true}
  ]);
  assert.equal(second.nextCursor, null);
});
