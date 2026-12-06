import assert from 'node:assert/strict';
import test from 'node:test';
import { currentNewsReport } from '../public/news.mjs';

test('cached ABC headlines expire at seven days from the earlier timestamp', () => {
  const first = '2026-12-01T14:00:00Z', later = '2026-12-02T15:00:00Z';
  const cutoff = Date.parse(first) + 7 * 86400_000;
  const records = [
    {id:'corrected', outletId:'abc-news', firstSeenAt:first, publishedAt:later},
    {id:'older', outletId:'abc-news', firstSeenAt:later, publishedAt:first},
    {id:'undated', outletId:'abc-news', firstSeenAt:later, publishedAt:null},
    {id:'other', outletId:'stateline', firstSeenAt:first, publishedAt:first},
  ];
  const source = {headlines:records};
  const before = currentNewsReport(source,cutoff-1);
  assert.equal(before.report,source);
  assert.equal(before.expiresAt,cutoff);
  const at = currentNewsReport(before.report,cutoff);
  assert.deepEqual(at.report.headlines.map(h=>h.id),['undated','other']);
  const final = currentNewsReport(at.report,at.expiresAt);
  assert.deepEqual(final.report.headlines.map(h=>h.id),['other']);
  assert.equal(final.expiresAt,Infinity);
});
