import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_NEWS } from '../public/sample-news.mjs';
import { SAMPLE } from '../public/sample.mjs';
import { indexHeadlineTopics } from '../public/headline-match.mjs';

test('offline headlines preserve the publication, search and conversation order of the demo', () => {
  const moon = SAMPLE_NEWS.headlines.find(h => h.id === 'sample-moon-countdown');
  const match = indexHeadlineTopics(SAMPLE.topics);
  assert.deepEqual(match(moon.title).map(t => t.id), ['moon']);
  assert.deepEqual(match(SAMPLE_NEWS.headlines.find(h => h.id === 'sample-library').title), []);
  const sightings = SAMPLE.observations.filter(row => row.topicId === 'moon');
  const first = source => Math.min(...sightings.filter(row => row.source === source).map(row => Date.parse(row.time)));
  assert.ok(Date.parse(SAMPLE.start) <= Date.parse(moon.publishedAt));
  assert.ok(Date.parse(moon.publishedAt) < Date.parse(moon.firstSeenAt));
  assert.equal(first('google') - Date.parse(moon.publishedAt), 25 * 60000);
  assert.equal(first('x') - Date.parse(moon.publishedAt), 55 * 60000);
  assert.ok(SAMPLE_NEWS.headlines.some(h => h.id === 'sample-moon-radio' && Date.parse(h.publishedAt) > first('x')));
});

test('sample articles belong to fictional outlets and include an undated observation', () => {
  const outletIds = new Set(SAMPLE_NEWS.outlets.map(outlet => outlet.id));
  assert.ok(SAMPLE_NEWS.outlets.every(outlet => outlet.name.includes('Demo')));
  assert.ok(SAMPLE_NEWS.headlines.every(h => outletIds.has(h.outletId) && h.url === null));
  assert.ok(SAMPLE_NEWS.headlines.some(h => !h.publishedAt && Number.isFinite(Date.parse(h.firstSeenAt))));
});
