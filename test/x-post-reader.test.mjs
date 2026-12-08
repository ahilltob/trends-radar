import assert from 'node:assert/strict';
import test from 'node:test';
import { RadarStore,topicId } from '../server/store.mjs';
import { createXPostReader } from '../server/x-post-reader.mjs';

const time = n => new Date(Date.UTC(2026,11,8,0,n)).toISOString();
const post = n => ({id:String(n),text:'Example at '+n,createdAt:time(n)});
const id = topicId('Asians');
const env = {X_PAID_COLLECTION_ENABLED:'true',X_BEARER_TOKEN:'test'};

function fixture() {
  const store = new RadarStore();
  store.record = async event => store.apply(event);
  function feed(minute,rows,locationId='x-ca') {
    store.apply({type:'feed',source:'x',locationId,time:time(minute),rows:rows.map(title=>({title}))});
  }
  feed(0,['Asians']);
  feed(60,[]);
  feed(120,['Asians']);
  feed(180,['Asians']);
  feed(181,['A different topic'],'x-us');
  let paid = 0;
  const xClient = {fetchPosts:async (title,window) => {
    assert.equal(title,'Asians');
    assert.deepEqual(window,{start:time(60),end:time(180)});
    paid++;
    return [post(1),post(179),post(181),{id:'123',text:'Undated'}];
  }};
  const reader = (config=env) => createXPostReader({env:config,store,xClient,now:()=>Date.parse(time(185))});
  return {store,reader,paid:()=>paid};
}

test('one verified run serves drawer, Why and later readers with bounded, dated posts',async ()=>{
  const {reader,paid,store} = fixture();
  const options={placeId:'CA',observedAt:time(180)};
  const result=await reader()(id,options);
  assert.deepEqual(result.posts,[post(179)]);
  assert.equal(result.runStartedAt,time(120));
  assert.equal(result.cached,false);
  assert.deepEqual((await reader({})(id,options)).posts,result.posts);
  assert.deepEqual((await reader()(id,{...options,asOf:time(185),mode:'replay'})).posts,result.posts);
  assert.deepEqual((await reader()(id,{...options,asOf:time(181),mode:'replay'})).posts,[]);
  assert.equal(store.savedXPosts.size,1);
  assert.equal(paid(),1);
});

test('a compatible legacy batch serves both paths and replay uses only information saved by its cutoff',async ()=>{
  const {reader,paid,store}=fixture();
  store.savedXPosts.set(id,{fetchedAt:time(184),posts:[post(0),post(179),post(181)]});
  const result=await reader()(id,{placeId:'CA',observedAt:time(180)});
  assert.deepEqual(result.posts,[post(179)]);
  assert.equal(result.cached,true);
  assert.deepEqual((await reader()(id,{placeId:'x-ca',observedAt:time(180),savedOnly:true})).posts,result.posts);
  assert.deepEqual((await reader()(id,{placeId:'CA',asOf:time(183),mode:'replay'})).posts,[]);
  // The first run must not borrow a newer saved sample or initiate paid replay.
  assert.deepEqual((await reader()(id,{placeId:'CA',asOf:time(30),mode:'replay'})).posts,[]);
  // An old empty batch and samples saved during a previous run cannot shield the new episode.
  store.savedXPosts.set(id,{fetchedAt:time(58),posts:[post(58)]});
  assert.deepEqual((await reader()(id,{placeId:'CA',savedOnly:true})).posts,[]);
  assert.equal(paid(),0);
});

test('forged time, wrong feed, missing saved rows and explicit saved-only never spend',async ()=>{
  const {reader,paid}=fixture();
  const read=reader();
  await assert.rejects(read(id,{placeId:'CA',observedAt:time(119)}),/no collected X trend/);
  await assert.rejects(read(id,{placeId:'US'}),/no collected X trend/);
  await assert.rejects(read(id,{placeId:'CA',observedAt:time(180),asOf:time(179),mode:'replay'}),/later than/);
  assert.equal((await read(id,{placeId:'CA',observedAt:time(0)})).fetchedAt,null);
  assert.deepEqual((await read(id,{placeId:'CA',savedOnly:true})).posts,[]);
  assert.equal(paid(),0);
});
