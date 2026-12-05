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
