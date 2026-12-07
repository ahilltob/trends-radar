import test from 'node:test';
import assert from 'node:assert/strict';
import { answerSampleAsk } from '../public/ask-sample.mjs';

const at = clock => new Date('2026-12-01T' + clock + ':00-05:00').toISOString();
const replay = (clock, extra) => ({mode:'replay', source:'both', topicId:'moon', asOf:at(clock), ...extra});

test('the 8:45 and 9:05 answers follow the replay, with linked source times', () => {
  const ask = clock => answerSampleAsk({question:'Where has this topic shown up?', context:replay(clock)});
  const early = ask('08:45'), late = ask('09:05');
  assert.equal(early.mode, 'sample');
  assert.match(early.notice, /fictional/i);
  assert.match(early.answer, /Florida Google · 8:30 AM ET \[1\]/);
  assert.doesNotMatch(JSON.stringify(early), /miami/i);
  const miami = late.sources.find(source => source.placeId === 'x-miami');
  assert.equal(miami.time, at('09:00'));
  assert.equal(miami.topicId, 'moon');
  assert.match(late.answer, /Miami X/);
  assert.ok(late.sources.every(source => source.time <= at('09:05')));
});

test('why answers cite available fictional headlines and exclude later reports', () => {
  const ask = clock => answerSampleAsk({question:'Why is this trending?', context:replay(clock)});
  assert.doesNotMatch(JSON.stringify(ask('08:10')), /countdown begins/i);
  const answer = ask('08:45');
  assert.match(answer.answer, /Moon mission countdown begins on the Florida coast.*8:05 AM ET/);
  assert.match(answer.answer, /possible explanation/);
  assert.ok(answer.sources.every(reference => !reference.url));
  assert.doesNotMatch(JSON.stringify(answer), /radio check/i);
});

test('a general national ranking uses that country’s polls and the requested source', () => {
  const answer = answerSampleAsk({question:'What ranked highest in Canada on X?', context:{mode:'live',topicId:'moon'}});
  assert.match(answer.answer, /Northern lights reached #1 in the Canada X/);
  assert.deepEqual([...new Set(answer.sources.map(reference => reference.placeId))], ['x-ca']);
  const before = answerSampleAsk({question:'What ranked highest in Canada on X?', context:replay('08:45')});
  assert.equal(before.sources.length, 0);
});

test('a follow-up can keep the topic while changing place, keeping city and province separate', () => {
  const answer = answerSampleAsk({question:'What about Toronto?', context:replay('13:10', {topicId:null,placeId:'CA-ON'}),
    history:[{role:'user',content:'When did the northern lights appear?'}]});
  assert.match(answer.answer, /Northern lights/);
  assert.deepEqual(answer.sources.map(reference => reference.placeId), ['x-toronto']);
  assert.doesNotMatch(answer.answer, /Ontario Google/);
});

test('rising topics compare ranks from successive visible polls', () => {
  const answer = answerSampleAsk({question:'What is picking up across Canada today?',context:replay('08:15')});
  assert.match(answer.answer, /Northern lights moved from #10 \[1\] to #7 \[2\] in the British Columbia Google feed/);
  assert.deepEqual(answer.sources.map(source => source.time), [at('08:00'), at('08:15')]);
});

test('unanswerable sample questions clearly describe what can be asked', () => {
  const answer = answerSampleAsk({question:'Write a poem about pancakes',context:replay('13:00')});
  assert.equal(answer.sources.length,0);
  assert.match(answer.answer, /offline demo/i);
});
