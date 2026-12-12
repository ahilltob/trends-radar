import test from 'node:test';
import assert from 'node:assert/strict';
import {trendContext, xPostsPath, xRankingPlace} from '../public/trend-context.mjs';
import {emptyPostDescription, postScopeDescription} from '../public/x-post-display.mjs';
import {samplePostsForPlace} from '../public/sample.mjs';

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

test('Ontario uses the Canadian ranking snapshot and its own post area in both the drawer and Why', () => {
  const ontario = {id:'CA-ON',name:'Ontario',country:'CA',kind:'province',feeds:{google:{id:'CA-ON'}}};
  const canada = {...place,kind:'country'};
  const toronto = {id:'x-toronto',name:'Toronto',country:'CA',kind:'city',feeds:{x:{id:'x-toronto'}}};
  const latestFeeds = [
    {source:'google',locationId:'CA-ON',time:later,rows:[{topicId:topic.id,title:'Go Local'}]},
    {source:'x',locationId:'x-toronto',time:later,rows:[{topicId:topic.id,title:'Go Local'}]},
    {source:'x',locationId:'x-ca',time:observedAt,rows:[{topicId:topic.id,title:'#GoLocal'}]}
  ];
  const selection = place => trendContext({mode:'live',source:'x',topic,place:xRankingPlace(place,canada),
    postPlace:place,asOf:later,latestFeeds});
  const regional = selection(ontario);
  assert.equal(regional.placeName,'Canada');
  assert.equal(regional.postPlaceName,'Ontario');
  assert.equal(regional.topicTitle,'#GoLocal');
  assert.deepEqual(params(regional),{topic:topic.id,placeId:'CA',postPlaceId:'CA-ON',observedAt});
  assert.deepEqual(params(selection(toronto)),{topic:topic.id,placeId:'x-toronto',observedAt:later});
  const state = {id:'US-NY',kind:'state',country:'US'};
  assert.equal(xRankingPlace(state,canada),state);
  const us = {id:'US',country:'US',name:'United States',kind:'country',feeds:{x:{id:'x-us'}}};
  assert.equal(xRankingPlace(state,us),us);
});

test('regional labels distinguish a zero-result search from a replay without saved results', () => {
  const sample = {searchScope:'regional',postRegion:{id:'CA-ON',name:'Ontario',kind:'province',country:'CA'},window:{start:observedAt,end:later}};
  assert.equal(postScopeDescription(sample.searchScope,sample.postRegion),'These posts were tagged in Ontario.');
  const empty = emptyPostDescription({...sample,fetchedAt:later},'live');
  assert.match(empty,/^We checked up to 10 posts tagged in Canada\. This sample contained no matching posts with an X place tag in Ontario\./);
  assert.match(empty,/The selected window was .*ET\./);
  assert.equal(postScopeDescription('regional',{name:'United States'}),'These posts were tagged in the United States.');
  const city = emptyPostDescription({...sample,postRegion:{name:'Toronto',kind:'city'},fetchedAt:later},'live');
  assert.match(city,/^This sample contained no matching posts with an X place tag in Toronto\./);
  assert.match(emptyPostDescription(sample,'live'),/No posts tagged in Ontario have been saved/);
  assert.match(emptyPostDescription(sample,'replay'),/No posts tagged in Ontario were saved/);
});

test('offline fictional posts respect city, subdivision, country and time', () => {
  const select = (placeId,cutoff=later)=>samplePostsForPlace('soccer',placeId,cutoff).map(post=>post.placeId);
  assert.deepEqual(select('x-toronto'),['x-toronto']);
  assert.deepEqual(select('CA-ON'),['x-toronto']);
  assert.deepEqual(select('CA'),['x-toronto','x-vancouver']);
  assert.deepEqual(select('x-us'),['x-los-angeles']);
  assert.deepEqual(select('US-NY'),[]);
  assert.deepEqual(select('CA-ON','2026-12-01T14:00:00Z'),[]);
});

test('savedOnly flag passes savedOnly=1 on X post requests for frozen archives', () => {
  const ctx = trendContext({mode:'live', source:'x', topic, place, asOf:later, savedOnly:true});
  assert.equal(ctx.savedOnly, true);
  assert.deepEqual(params(ctx), {topic:topic.id, placeId:'CA', savedOnly:'1'});
});
