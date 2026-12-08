import test from 'node:test';
import assert from 'node:assert/strict';
import { createXNewsSearch } from '../server/x-news-search.mjs';

const env = {X_PAID_COLLECTION_ENABLED:'true',X_BEARER_TOKEN:'example'};
const observedAt='2026-12-08T01:00:00Z', now=()=>Date.parse('2026-12-08T02:05:00Z');
const story={id:'17111',name:'New York subway disruption',summary:'The subway closed in New York after a power failure.',
  updated_at:'2026-12-08T00:45:00Z'};
test('X News searches the unmodified topic, coalesces identical searches, then filters stories by each snapshot',async t=>{
  const fetchImpl=t.mock.fn(async (url,options)=>{
    assert.equal(url.origin+url.pathname,'https://api.x.com/2/news/search');
    assert.equal(url.searchParams.get('query'),'#Transit');
    assert.equal(url.searchParams.get('max_results'),'5');
    assert.ok(url.searchParams.get('news.fields').includes('updated_at'));
    assert.equal(options.headers.Authorization,'Bearer example');
    return Response.json({data:[story,{...story,id:'17112',updated_at:'2026-12-08T01:10:00Z'},
      {...story,id:'17113',last_updated_at_ms:'2026-12-08T04:00:00Z'},
      {...story,id:'17114',updated_at:undefined,last_updated_at_ms:'2026-12-08T00:40:00Z'},
      {...story,id:'17115',updated_at:undefined}]});
  });
  const search=createXNewsSearch({env,now,fetchImpl});
  const [first,repeat]=await Promise.all([1,2].map(()=>search({topic:'#Transit',observedAt})));
  assert.equal(fetchImpl.mock.callCount(),1);
  assert.deepEqual(first,repeat);
  const later=await search({topic:'#Transit',observedAt:'2026-12-08T01:20:00Z'});
  assert.equal(fetchImpl.mock.callCount(),2);
  assert.equal(first.status,'matched');
  assert.deepEqual(first.stories.map(s=>s.url),['https://x.com/i/trending/17111','https://x.com/i/trending/17114']);
  assert.equal(later.stories.length,3);
});

test('known provider rejections can recover after cooldown while ambiguous dispatches stay claimed',async t=>{
  let clock=now(),calls=0;
  const args={topic:'SkyTrain',observedAt};
  const fetchImpl=t.mock.fn(async()=>{
    if (++calls===1) return new Response('',{status:429,headers:{'retry-after':'120'}});
    return Response.json({data:[story]});
  });
  const search=createXNewsSearch({env,now:()=>clock,fetchImpl});
  assert.equal((await search(args)).httpStatus,429);
  clock+=70_000;
  assert.equal((await search(args)).httpStatus,429);
  clock+=60_000;
  assert.equal((await search(args)).status,'matched');
  assert.equal(fetchImpl.mock.callCount(),2);
  const interrupted=t.mock.fn(async()=>{throw new Error('connection interrupted');});
  const uncertain=createXNewsSearch({env,now:()=>clock,fetchImpl:interrupted});
  assert.equal((await uncertain(args)).status,'unavailable');
  clock+=3_600_000;
  assert.equal((await uncertain(args)).status,'unavailable');
  assert.equal(interrupted.mock.callCount(),1);
});

test('paid permission, old snapshots, HTTP errors and empty results have distinct outcomes',async t=>{
  const fetchImpl=t.mock.fn(async()=>new Response('',{status:403}));
  const off=createXNewsSearch({env:{...env,X_PAID_COLLECTION_ENABLED:'false'},now,fetchImpl});
  const search=createXNewsSearch({env,now,fetchImpl});
  assert.equal((await off({topic:'SkyTrain',observedAt})).status,'disabled');
  assert.equal((await search({topic:'SkyTrain',observedAt:'2025-01-01T00:00:00Z'})).status,'outside_window');
  assert.equal(fetchImpl.mock.callCount(),0);
  assert.deepEqual(await search({topic:'SkyTrain',observedAt}),{status:'unavailable',stories:[],httpStatus:403});
  const empty=createXNewsSearch({env,now,fetchImpl:async()=>Response.json({meta:{result_count:0}})});
  assert.deepEqual(await empty({topic:'SkyTrain',observedAt}),{status:'empty',stories:[]});
});
