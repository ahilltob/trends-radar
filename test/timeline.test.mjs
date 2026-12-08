import assert from 'node:assert/strict';
import test from 'node:test';
import { stepMs, timelineBars, replayStops, nextReplayTime, latestReplayTime, headlineReplayRange } from '../public/timeline.mjs';
import { indexRankHistory, rankAt } from '../public/rank-history.mjs';

test('opening a headline extends only the display range and keeps the exact publication and observation times', () => {
  const start=Date.parse('2026-12-05T08:45:00Z');
  const end=Date.parse('2026-12-05T23:00:00Z');
  const before='2026-12-05T02:45:01Z';
  const seen=Date.parse('2026-12-05T08:59:01.238Z');
  const range=headlineReplayRange(start,end,before);
  assert.deepEqual(range,{start:Date.parse(before),end});
  assert.equal(timelineBars([{at:seen,locationId:'CA'}],range.start,range.end)[0].at,seen);
  assert.equal(rankAt([{at:seen,rank:1}],range.start),null);
  const later='2026-12-06T11:22:33.012Z';
  assert.deepEqual(headlineReplayRange(start,end,later),{start,end:Date.parse(later)});
  for(const publication of [null,undefined,'unknown','2026-12-05T12:01:20Z']) {
    assert.deepEqual(headlineReplayRange(start,end,publication),{start,end});
  }
});

test('a bar starts exactly at its first saved sighting, including a delayed poll', () => {
  const start = Date.UTC(2026, 11, 5, 16);
  const delayed = start + stepMs + 4123;
  const end = start + 2*stepMs + 101;
  const rows = [end,delayed+700,start,delayed,delayed+50].map((at, i) => ({at,locationId:'feed-'+i}));
  const bars = timelineBars(rows, start, end);
  assert.deepEqual(bars, [
    {at:start, lastAt:start, until:start+stepMs, count:1},
    {at:delayed, lastAt:delayed+700, until:start+2*stepMs, count:3},
    {at:end, lastAt:end, until:end, count:1},
  ]);
  const snapshots = [{at:delayed, rank:10, total:50}];
  assert.equal(rankAt(snapshots, bars[1].at-1), null);
  assert.equal(rankAt(snapshots, bars[1].at).rank, 10);
  const stops = replayStops(new Map([['x-toronto',snapshots]]), rows);
  assert.equal(nextReplayTime(stops, start, end, start + stepMs), delayed);
  assert.equal(latestReplayTime(stops, start, end, delayed-1), start+stepMs);
  assert.equal(latestReplayTime(stops, start, end, delayed), delayed);
  assert.equal(latestReplayTime(stops, start, end, end+100), end);
});

test('one elapsed frame consumes clustered changes without stretching the playback duration', () => {
  const start = 0, end = 30*stepMs;
  const snapshots = Array.from({length:400}, (_,i)=>({at:stepMs+i*5, rank:i%2+1, total:50}));
  const history = new Map([['CA',snapshots]]);
  const stops = replayStops(history, []);
  assert.equal(stops.length, 400);
  assert.equal(latestReplayTime(stops, start, end, stepMs+893), stepMs+890);
  assert.equal(nextReplayTime(stops, start, end, stepMs+890), stepMs+895);
  assert.equal(nextReplayTime(stops, start, end, stepMs+2200), 2*stepMs);
  assert.equal(nextReplayTime(stops, start, end, end-1), end);
  assert.equal(latestReplayTime(stops, start, end, end-1), end-stepMs);
});

test('source filters keep shared rank stops and a partial last interval keeps its observed position', () => {
  const start=0, end=8*stepMs+12000;
  const history=new Map([['CA',[{at:stepMs+500, rank:1},{at:stepMs+600, rank:1}]],
    ['x-toronto',[{at:3*stepMs+8800,rank:5},{at:end,rank:null}]]]);
  const google=[{at:stepMs+500}], x=[{at:3*stepMs+8800}];
  assert.deepEqual(replayStops(history,google),replayStops(history,x));
  assert.deepEqual(timelineBars([{at:end-2000,locationId:'CA'},{at:end,locationId:'x-ca'}], start,end),[
    {at:end-2000,lastAt:end,until:end,count:2}]);
  assert.deepEqual(timelineBars([{at:end,locationId:'CA'}],end,end),[{at:end,lastAt:end,until:end,count:1}]);
  assert.deepEqual(timelineBars([],0,0),[]);
});

test('bars count distinct filtered feeds in successful polls, including repeated listings and returns', () => {
  const start = Date.parse('2026-12-08T00:00:00Z');
  const at = minute => start + minute*60_000;
  const poll = (minute,rank,error=false) => ({time:new Date(at(minute)).toISOString(),rank,total:20,error});
  const firstRows = [{at:at(1),locationId:'CA'},{at:at(2),locationId:'x-ca'}];
  const history = indexRankHistory([
    {locationId:'CA',snapshots:[poll(1,3),poll(4,2),poll(16,3),poll(31,3,true),poll(46,null),poll(65,4)]},
    {locationId:'x-ca',snapshots:[poll(2,1),poll(17,null),poll(34,null,true)]}
  ]);
  const bars = (index,ids) => timelineBars(firstRows, start, at(75), index, ids)
    .map(({at,lastAt,count}) => [at,lastAt,count]);
  assert.deepEqual(bars(undefined),[[at(1),at(2),2]]);
  assert.deepEqual(bars(history),[[at(1),at(4),2],[at(16),at(16),1],[at(65),at(65),1]]);
  assert.deepEqual(bars(history,new Set(['CA'])),[[at(1),at(4),1],[at(16),at(16),1],[at(65),at(65),1]]);
  assert.deepEqual(bars(history,new Set(['x-ca'])),[[at(2),at(2),1]]);
  assert.deepEqual(bars(history,new Set(['US'])),[]);
});
