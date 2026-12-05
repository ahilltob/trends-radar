import test from 'node:test';
import assert from 'node:assert/strict';
import {SAMPLE} from '../public/sample.mjs';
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
