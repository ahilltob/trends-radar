import test from 'node:test';
import assert from 'node:assert/strict';
import {GOOGLE_CATALOG, isGoogleFeedId} from '../public/geo/places.mjs';
import {buildPlaceIndex} from '../public/places.mjs';
import {SAMPLE} from '../public/sample.mjs';
import {fetchGoogleLocation, GOOGLE_LOCATIONS} from '../server/google.mjs';

const expected = {
  '819':'Seattle-Tacoma WA', '807':'San Francisco-Oakland-San Jose CA', '803':'Los Angeles CA',
  '751':'Denver CO', '623':'Dallas-Ft. Worth TX', '613':'Minneapolis-St. Paul MN',
  '602':'Chicago IL', '505':'Detroit MI', '524':'Atlanta GA', '528':'Miami-Ft. Lauderdale FL',
  '511':'Washington DC (Hagerstown MD)', '506':'Boston MA-Manchester NH', '501':'New York NY'
};
const baltimore = {
  id:'512', name:'Baltimore MD', country:'US', kind:'metro', geo:'512', source:'google',
  lat:39.29, lon:-76.61
};

test('the collector and the map share the same 13 metro markets and all 66 broader feeds', () => {
  assert.strictEqual(GOOGLE_LOCATIONS,GOOGLE_CATALOG);
  const metros = GOOGLE_CATALOG.filter(place => place.kind === 'metro');
  assert.deepEqual(Object.fromEntries(metros.map(m => [m.id,m.name])), expected);
  assert.equal(GOOGLE_CATALOG.filter(p => p.kind === 'country').length,2);
  assert.equal(GOOGLE_CATALOG.filter(p => p.kind !== 'country' && p.kind !== 'metro').length,64);
  const index = buildPlaceIndex([...SAMPLE.locations,baltimore]);
  assert.equal(index.byId.has(baltimore.id),false);
  for (const m of metros) {
    assert.ok(isGoogleFeedId(m.id));
    assert.ok(index.byId.has(m.id));
    assert.ok(SAMPLE.latestFeeds.some(f => f.source === 'google' && f.locationId === m.id && f.rows.length));
  }
});

test('retired metro codes cannot trigger requests or enter the sample replay', async () => {
  let n = 0;
  await assert.rejects(fetchGoogleLocation(baltimore, async () => { n++; }), /Unknown Google/);
  assert.equal(n,0);
  for(const row of [...SAMPLE.observations,...SAMPLE.latestFeeds].filter(r => r.source === 'google')) {
    assert.ok(isGoogleFeedId(row.locationId),row.locationId);
  }
  assert.equal(SAMPLE.locations.filter(l => l.source==='x' && l.kind==='city').length,21);
});
