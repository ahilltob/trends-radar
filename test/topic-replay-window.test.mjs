import assert from 'node:assert/strict';
import test from 'node:test';
import {indexReport, firstReplaySighting} from '../public/replay-index.mjs';
import {stepMs, topicReplayWindow} from '../public/timeline.mjs';

const archiveStart = Date.parse('2026-12-05T12:00:00Z');
const archiveEnd = Date.parse('2026-12-08T04:00:00Z');
const first = Date.parse('2026-12-07T19:00:01.296-05:00');

test('a topic first recorded days into the archive opens on its earliest feed with a 15-minute lead-in', () => {
  const observations = [
    {topicId:'teams', source:'x', locationId:'x-ca', time:new Date(first+3600_000).toISOString()},
    {topicId:'weather', source:'google', locationId:'CA', time:new Date(archiveStart).toISOString()},
    {topicId:'teams', source:'google', locationId:'CA-ON', time:new Date(first).toISOString()}
  ];
  const {byTopic} = indexReport({topics:[], locations:[], observations});
  const earliest = byTopic.get('teams')[0].at;
  assert.deepEqual(topicReplayWindow(archiveStart, archiveEnd, earliest),
    {start:first-stepMs, cursor:first, end:archiveEnd});
});

test('opening a headline uses its exact publication time on either side of the topic window', () => {
  for (const time of [first-5*stepMs, first+stepMs, archiveEnd+stepMs]) {
    assert.deepEqual(topicReplayWindow(archiveStart, archiveEnd, first, new Date(time).toISOString()),
      {start:Math.min(first-stepMs,time), cursor:time, end:Math.max(archiveEnd,time)});
  }
});

test('the lead-in stops at the available archive boundary and empty collections retain their bounds', () => {
  const early = archiveStart+1500;
  assert.deepEqual(topicReplayWindow(archiveStart, archiveEnd, early),
    {start:archiveStart, cursor:early, end:archiveEnd});
  assert.deepEqual(topicReplayWindow(archiveStart, archiveEnd, undefined),
    {start:archiveStart, cursor:archiveEnd, end:archiveEnd});
});

test('a Canadian Google link opens its range and cursor from Google in Canada even if Texas listed it a day earlier', () => {
  const locations = [
    {id:'US-TX',country:'US',kind:'state'}, {id:'x-ca',country:'CA',kind:'country'},
    {id:'CA-ON',country:'CA',kind:'province'}, {id:'CA',country:'CA',kind:'country'}
  ];
  const add = (locationId,source,at) => ({topicId:'teams',locationId,source,time:new Date(at).toISOString()});
  const {byTopic,locations:places} = indexReport({topics:[],locations,observations:[
    add('US-TX','google',first-86400_000), add('x-ca','x',first-stepMs),
    add('CA-ON','google',first), add('CA','google',first+stepMs)
  ]});
  const rows = byTopic.get('teams');
  const canada = firstReplaySighting(rows,places,{source:'google',country:'CA'});
  assert.deepEqual(topicReplayWindow(archiveStart,archiveEnd,canada),
    {start:first-stepMs,cursor:first,end:archiveEnd});
  assert.equal(firstReplaySighting(rows,places,{source:'google',country:'CA',kinds:['country']}),first+stepMs);
  assert.equal(firstReplaySighting(rows,places),first-86400_000);
  assert.equal(firstReplaySighting(rows,places,{source:'x',country:'US'}),first-86400_000);
});
