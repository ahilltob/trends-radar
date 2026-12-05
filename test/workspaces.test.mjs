import test from 'node:test';
import assert from 'node:assert/strict';
import {SAMPLE, sampleRankHistory} from '../public/sample.mjs';
import {buildPlaceIndex} from '../public/places.mjs';
import {GOOGLE_LOCATIONS} from '../server/google.mjs';

test('country comparison and province/city browsing keep the original feed scopes', () => {
  const index=buildPlaceIndex(SAMPLE.locations);
  for(const code of ['CA','US']){
    const national=index.byId.get(code);
    assert.equal(national.feeds.google.id,code);
    assert.equal(national.feeds.x.id,'x-'+code.toLowerCase());
    assert.ok(SAMPLE.latestFeeds.some(f=>f.locationId===national.feeds.x.id && f.rows.length));
  }
  assert.deepEqual(Object.keys(index.byId.get('CA-ON').feeds),['google']);
  const cities=index.childrenOf('CA-ON').filter(p=>p.kind==='city');
  assert.deepEqual(cities.map(p=>p.name).sort(),['Ottawa','Toronto']);
  assert.ok(cities.every(p=>p.feeds.x && !p.feeds.google));
  const googlePlaces=SAMPLE.locations.filter(l=>l.source==='google');
  assert.deepEqual(googlePlaces.map(l=>l.id).sort(),GOOGLE_LOCATIONS.map(l=>l.id).sort());
  for(const metro of index.places.filter(p=>p.kind==='metro')){
    assert.ok(metro.parentIds.some(id=>['state','district'].includes(index.byId.get(id)?.kind)));
  }
});

test('sample latest topics all replay and overlapping layers use independent first-seen times', () => {
  for(const feed of SAMPLE.latestFeeds){
    for(const row of feed.rows){
      assert.ok(SAMPLE.observations.some(o=>
        o.source===feed.source && o.locationId===feed.locationId && o.topicId===row.topicId && o.time<=feed.time));
    }
  }
  const noon=new Date('2026-12-01T12:00:00-05:00').toISOString();
  const film=SAMPLE.observations.filter(row=>row.topicId==='film');
  assert.ok(film.some(row=>row.source==='x' && row.locationId==='x-toronto' && row.time<=noon));
  assert.ok(film.some(row=>row.source==='google' && row.locationId==='CA-ON' && row.time>noon));
  assert.ok(!film.some(row=>row.locationId==='CA-ON' && row.time<=noon));
});

test('offline rank history agrees with first sightings and final feed lists', () => {
  const occupied = new Set();
  for (const topic of SAMPLE.topics) {
    const history = sampleRankHistory(topic.id);
    for (const feed of history.feeds) {
      const first = feed.snapshots.find(snapshot => snapshot.rank !== null);
      const sighting = SAMPLE.observations.find(row => row.topicId === topic.id && row.locationId === feed.locationId);
      assert.equal(first.time, sighting.time);
      assert.equal(first.rank, sighting.rank);
      const latest = SAMPLE.latestFeeds.find(row => row.locationId === feed.locationId);
      const latestRank = latest.rows.find(row => row.topicId === topic.id)?.rank ?? null;
      assert.equal(feed.snapshots.at(-1).rank, latestRank);
      assert.equal(feed.snapshots.at(-1).total, latest.rows.length);
      for (const sample of feed.snapshots) {
        if (sample.rank === null) continue;
        assert.ok(Number.isInteger(sample.rank) && sample.rank >= 1 && sample.rank <= sample.total);
        const slot = JSON.stringify([feed.locationId, sample.time, sample.rank]);
        assert.ok(!occupied.has(slot), 'duplicate rank in sample poll: '+slot);
        occupied.add(slot);
      }
    }
  }
});

test('Northern lights has the same absolute #10 in Ontario and Toronto, then moves and drops out', () => {
  const history = sampleRankHistory('aurora');
  const sampleAt = (place, hour) => history.feeds.find(row => row.locationId === place).snapshots
    .find(row => row.time === new Date('2026-12-01T'+hour+':00:00-05:00').toISOString());
  assert.equal(sampleAt('CA-ON','13').rank,10);
  assert.equal(sampleAt('CA-ON','13').total,10);
  assert.equal(sampleAt('x-toronto','13').rank,10);
  assert.equal(sampleAt('x-toronto','13').total,50);
  assert.equal(sampleAt('x-toronto','14').rank,1);
  assert.equal(sampleAt('x-toronto','15').rank,null);
  assert.equal(sampleAt('x-toronto','16').rank,6);
});
