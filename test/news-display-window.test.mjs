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

test('latest available ABC preview expires on a day with no published rows', () => {
  const firstSeenAt = '2026-12-01T14:00:00Z', publishedAt = '2026-12-02T15:00:00Z';
  const expires = Date.parse(firstSeenAt) + 7 * 86400_000;
  const latestHeadline = {outletId:'abc-news', firstSeenAt, publishedAt};
  const other = {outletId:'stateline', latestPublishedAt:publishedAt, latestHeadline:{...latestHeadline,outletId:'stateline'}};
  const report = {headlines:[], status:[{outletId:'abc-news', latestPublishedAt:publishedAt, latestHeadline}, other]};
  const before = currentNewsReport(report, expires-1);
  assert.equal(before.report, report);
  assert.equal(before.expiresAt, expires);
  const after = currentNewsReport(report, expires);
  assert.equal(after.report.status[0].latestPublishedAt, null);
  assert.equal(after.report.status[0].latestHeadline, null);
  assert.equal(after.report.status[1], other);
  assert.equal(after.expiresAt, Infinity);
});
