import assert from 'node:assert/strict';
import test from 'node:test';
import { supportsReportedDates } from '../server/ask-x-dates.mjs';

const pages = [{publishedAt:'2026-12-04'}, {publishedAt:'2026-12-07'}];
const support = [
  {sourceId:1,quote:'Today we announced a visit to Toronto on December 11 and Ottawa on December 12.'},
  {sourceId:2,quote:'On December 7, the outlet reported that the prime minister might attend the rally.'}
];
const check = (statement, refs=support) => supportsReportedDates({statement,support:refs},pages);

test('a report about a rally cannot supply the announcement date for the earlier official release', () => {
  assert.equal(check('On December 7 the government announced a visit on December 11 and December 12.'),false);
  assert.equal(check('On December 7 the government announced a visit.'),false);
  assert.equal(check('On December 4 the government announced a visit on December 11 and December 12.',[support[0]]),true);
  assert.equal(check('A December 7 report said he might attend the rally.',[support[1]]),true);
});

test('an article resolves its own relative day and explicit dates across English and French formats', () => {
  const refs = [{sourceId:1,quote:"Aujourd’hui, nous avons annoncé la visite du 11 décembre 2026."}];
  assert.equal(check('On December 4 the government announced a visit for December 11, 2026.',refs),true);
  assert.equal(check('The scheduled visit was on December 11, 2025.',refs),false);
  assert.equal(check('The government announced a visit.',refs),true);
});
