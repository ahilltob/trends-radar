import test from 'node:test';
import assert from 'node:assert/strict';
import {trendContext, xPostsPath} from '../public/trend-context.mjs';

const topic = {id:'live-abc', title:'Extend TS2023'};
const place = {id:'CA', name:'Canada', country:'CA', feeds:{x:{id:'x-ca'}}};
const observedAt = '2026-12-07T01:00:00.000Z';
const later = '2026-12-07T01:45:00.000Z';
const params = context => Object.fromEntries(new URL(xPostsPath(context), 'http://localhost').searchParams);

test('an X row and its Why answer share the exact selected feed, spelling and snapshot', () => {
  const latestFeeds = [
    {source:'google',locationId:'CA',time:later,rows:[{topicId:topic.id,title:'Extend TS2023'}]},
    {source:'x',locationId:'x-toronto',time:later,rows:[{topicId:topic.id,title:'TS2023'}]},
    {source:'x',locationId:'x-ca',time:observedAt,rows:[{topicId:topic.id,title:'#ExtendTS2023'}]}
  ];
  const selection = {mode:'live',source:'x',topic,place,asOf:later,latestFeeds};
  const context = trendContext(selection);
  assert.equal(context.topicTitle,'#ExtendTS2023');
  assert.equal(context.observedAt,observedAt);
  assert.deepEqual(params(context),{topic:context.topicId,placeId:context.placeId,observedAt});
  assert.equal(trendContext({...selection,source:'google'}).observedAt,undefined);
  assert.equal(trendContext({...selection,topic:{id:'other',title:'Other'}}).observedAt,undefined);
});

test('replay passes its cutoff and the last listed X snapshot for the selected feed', () => {
  const selected = {id:'x-toronto',name:'Toronto',country:'CA',source:'x'};
  const selection = {mode:'replay',source:'x',topic,place:selected,asOf:later,rank:{time:observedAt,rank:2}};
  assert.deepEqual(params(trendContext(selection)),{topic:topic.id,placeId:'x-toronto',observedAt,asOf:later});
  assert.deepEqual(params(trendContext({...selection,rank:{time:later,rank:null}})),
    {topic:topic.id,placeId:'x-toronto',asOf:later});
  assert.deepEqual(params(trendContext({...selection,place:null,country:'CA'})),
    {topic:topic.id,placeId:'CA',asOf:later});
});
