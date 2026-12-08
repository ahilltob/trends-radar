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

test('the verified event date can come from the schedule while a second source establishes what is happening',()=>{
  const scope={topic:'Cowboys',observedAt:'2026-12-08T02:25:00Z'};
  const date='The Seattle Seahawks face the Dallas Cowboys at Lumen Field on December 7, 2026.';
  const state='The Seahawks lead the Cowboys 21-10 in the second quarter.';
  const refs=[{sourceId:1,quote:date},{sourceId:2,quote:state}];
  const sources=[{publishedAt:'2026-12-07T15:00:00Z'},{publishedAt:'2026-12-08T02:15:00Z'}];
  const statement='On December 7, the Dallas Cowboys were playing the Seattle Seahawks at Lumen Field.';
  assert.equal(supportsReportedDates({statement,support:refs},sources,scope),true);
  assert.equal(supportsReportedDates({statement:statement.replace('December 7','December 6'),support:refs},sources,scope),false);
  assert.equal(supportsReportedDates({statement,support:refs},[{publishedAt:'2026-12-08T05:00:00Z'},sources[1]],scope),false);
});

test('a source clock can resolve a quoted relative day without assuming the map or UTC date',()=>{
  const scope={topic:'Harbour Council',observedAt:'2026-12-08T02:25:00Z'};
  const page={publishedAt:'2026-12-08T01:30:00Z'};
  const statement='Harbour Council opened the hearing on December 7.';
  const checkQuote=quote=>supportsReportedDates({statement,support:[{sourceId:1,quote}]},[page],scope);
  assert.equal(checkQuote('Harbour Council opened the hearing today at 8:00 p.m. ET.'),true);
  assert.equal(checkQuote('Harbour Council opened the hearing today.'),false);
  assert.equal(checkQuote('Harbour Council opened the hearing.'),false);
  assert.equal(supportsReportedDates({statement:'The hearing opened on December 7, 2024.',support:[
    {sourceId:1,quote:'Harbour Council opened the hearing on December 7.'}]},[page],scope),false);
});
