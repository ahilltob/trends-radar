import test from 'node:test';
import assert from 'node:assert/strict';
import { indexRankHistory, loadRankHistory, rankAt } from '../public/rank-history.mjs';

const at = minute => new Date(Date.UTC(2026, 11, 5, 21, minute, 0, 850)).toISOString();
const row = (minute, rank, total, extra) => ({ time: at(minute), rank, total, ...extra });

test('heat changes at the actual observation, survives a failed poll, and clears on a successful omission', () => {
  const history = indexRankHistory([{locationId:'x-toronto', snapshots:[
    row(0, 37, 50), row(60, 1, 50), row(120, 1, 50, {error:true}),
    row(180, null, 48), row(240, 10, 50)
  ]}]).get('x-toronto');
  const position = minute => rankAt(history, Date.parse(at(minute)));
  assert.equal(rankAt(history, Date.parse(at(0)) - 1), null);
  assert.equal(rankAt(history, Date.parse(at(60)) - 1).rank, 37);
  assert.equal(position(60).rank, 1);
  assert.equal(position(120).rank, 1);
  assert.equal(position(120).time, at(60));
  assert.equal(position(120).failedAt, at(120));
  assert.equal(position(180).rank, null);
  assert.equal(position(180).time, at(180));
  assert.equal(position(180).failedAt, null);
  assert.equal(position(240).rank, 10);
  assert.equal(position(0).rank, 37);
});

test('paged history joins split feeds and keeps Google and X positions independent', async () => {
  const urls = [];
  const read = async path => {
    urls.push(new URL(path, 'https://radar.example'));
    const snapshots = urls.length === 1 ? [
      {locationId:'x-ca', snapshots:[row(0, 10, 50)]},
      {locationId:'CA', snapshots:[row(0, 10, 10)]}
    ] : [{locationId:'CA', snapshots:[row(15, null, 10)]}];
    return {topicId:'a/b', feeds:snapshots, nextCursor:urls.length === 1 ? 'c+1' : null};
  };
  const index = await loadRankHistory('a/b', read);
  assert.deepEqual(urls.map(u=>[u.searchParams.get('topic'),u.searchParams.get('cursor')]), [['a/b', null],['a/b','c+1']]);
  assert.equal(rankAt(index.get('CA'), Date.parse(at(0))).rank, 10);
  assert.equal(rankAt(index.get('CA'), Date.parse(at(15))).rank, null);
  assert.equal(rankAt(index.get('x-ca'), Date.parse(at(15))).rank, 10);
});

test('a temporary server failure retries the same history page and keeps earlier pages', async () => {
  const cursors = [];
  const first = {topicId:'topic',feeds:[{locationId:'CA',snapshots:[row(0,1,10)]}],nextCursor:'older:1'};
  const final = {topicId:'topic',feeds:[{locationId:'x-ca',snapshots:[row(15,2,50)]}]};
  const history = await loadRankHistory('topic', async path => {
    const cursor = new URL(path,'https://radar.example').searchParams.get('cursor');
    cursors.push(cursor);
    if (!cursor) return first;
    if (cursors.length === 2) throw Object.assign(new Error('Service unavailable'),{status:503});
    return final;
  });
  assert.deepEqual(cursors,[null,'older:1','older:1']);
  assert.equal(rankAt(history.get('CA'), Date.parse(at(0))).rank, 1);
  assert.equal(rankAt(history.get('x-ca'), Date.parse(at(15))).rank, 2);
});

test('a rejected continuation restarts from page one without mixing revisions', async () => {
  const cursors = [];
  const history = await loadRankHistory('topic', async path => {
    const cursor = new URL(path,'https://radar.example').searchParams.get('cursor');
    cursors.push(cursor);
    if (cursors.length === 1) return {
      topicId:'topic',feeds:[{locationId:'CA',snapshots:[row(0,1,10)]}],nextCursor:'9:12'
    };
    if (cursor) throw Object.assign(new Error('Invalid replay cursor.'),{status:400});
    return {topicId:'topic',feeds:[{locationId:'x-ca',snapshots:[row(15,2,50)]}]};
  });
  assert.deepEqual(cursors,[null,'9:12',null]);
  assert.equal(history.has('CA'),false);
  assert.equal(rankAt(history.get('x-ca'), Date.parse(at(15))).rank, 2);
});

test('a temporary failure gives up after one automatic retry', async () => {
  let requests=0;
  await assert.rejects(loadRankHistory('topic', async () => {
    requests++;
    throw new DOMException('The request timed out.','TimeoutError');
  }),{name:'TimeoutError'});
  assert.equal(requests,2);
});

test('closing a request during the retry delay prevents another fetch', async () => {
  let requests=0;
  const controller=new AbortController();
  const pending=loadRankHistory('topic', async () => {
    requests++;
    setTimeout(() => controller.abort(),0);
    throw new TypeError('Failed to fetch');
  }, controller.signal);
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(requests,1);
});

test('a permanent history error is returned without retrying', async () => {
  let requests=0;
  await assert.rejects(loadRankHistory('topic', async () => {
    requests++;
    throw Object.assign(new Error('Unknown replay topic.'),{status:404});
  }),{status:404});
  assert.equal(requests,1);
});
