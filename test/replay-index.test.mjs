import assert from 'node:assert/strict';
import test from 'node:test';
import {indexReport} from '../public/replay-index.mjs';

test('a report index keeps each story chronological and finds its first X sighting independently', () => {
  const google={id:'CA'}, x={id:'x-ca'}, topic={id:'ice'}, other={id:'rain'};
  const data={topics:[topic,other],locations:[google,x],observations:[
    {topicId:'ice',locationId:'x-ca',source:'x',time:'2026-12-01T12:03:24.021Z'},
    {topicId:'rain',locationId:'CA',source:'google',time:'2026-12-01T12:02:00.000Z'},
    {topicId:'ice',locationId:'CA',source:'google',time:'2026-12-01T12:01:00.000Z'},
    {topicId:'ice',locationId:'x-us',source:'x',time:'2026-12-01T12:02:17.311Z'}
  ]};
  const index=indexReport(data);
  assert.deepEqual(index.rows.map(r=>r.locationId),['CA','CA','x-us','x-ca']);
  assert.deepEqual(index.byTopic.get('ice').map(r=>r.locationId),['CA','x-us','x-ca']);
  assert.equal(index.firstX.get('ice'),Date.parse('2026-12-01T12:02:17.311Z'));
  assert.equal(index.firstX.has('rain'),false);
  assert.deepEqual(index.recordedIds,new Set(['CA','x-ca','x-us']));
  assert.equal(index.locations.get('CA'),google);
  assert.equal(index.topics.get('ice'),topic);
  assert.equal(data.observations[0].locationId,'x-ca');
});
