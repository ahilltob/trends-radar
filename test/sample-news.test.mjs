import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_NEWS } from '../public/sample-news.mjs';
import { SAMPLE } from '../public/sample.mjs';
import { indexHeadlineTopics } from '../public/headline-match.mjs';
import { headlineComparison } from '../public/news.mjs';
import { indexReport } from '../public/replay-index.mjs';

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

test('sample comparison finds a paraphrase using the summary, and rejections never become replay matches', () => {
  const matchWords=indexHeadlineTopics(SAMPLE.topics), index=indexReport(SAMPLE);
  const aurora=SAMPLE_NEWS.headlines.find(h=>h.id==='sample-aurora-photos');
  assert.deepEqual(matchWords(aurora.title),[]);
  assert.ok(aurora.summary.includes(aurora.matchReviews[0].articleEvidence));
  const result=headlineComparison(aurora,index,matchWords);
  assert.deepEqual(result.matches.map(t=>t.id),['aurora']);
  assert.equal(result.first.get('aurora').google.locationId,'CA-BC');
  assert.equal(result.first.get('aurora').x.locationId,'x-edmonton');
  const library=SAMPLE_NEWS.headlines.find(h=>h.id==='sample-library');
  assert.ok(library.matchReviews.every(r=>r.verdict==='different'));
  assert.equal(headlineComparison(library,index,matchWords).matches.length,0);
});

test('per-source review decisions take precedence over wording and first-ever sightings', () => {
  const article=SAMPLE_NEWS.headlines.find(h=>h.id==='sample-moon-countdown');
  const [g,x]=article.matchReviews;
  const later={...g, seenAt:'2026-12-01T22:00:00Z',locationId:'CA'};
  const outOfRange={...x,seenAt:'2026-11-20T00:00:00Z'};
  const index=indexReport(SAMPLE);
  const result=headlineComparison({...article,matchReviews:[later,{...x,verdict:'unclear'},g,outOfRange]},index);
  assert.equal(result.matches.length,1);
  assert.equal(result.first.get('moon').google.time,g.seenAt);
  assert.equal(result.first.get('moon').x,undefined);
  assert.equal(headlineComparison({...article,matchReviews:[]},index).matches.length,0);
  const {matchReviews,...legacy}=article;
  assert.equal(headlineComparison(legacy,index,indexHeadlineTopics(SAMPLE.topics)).matches.length,1);
});
