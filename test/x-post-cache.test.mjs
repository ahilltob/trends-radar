import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCachedXPosts } from '../server/x-post-cache.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const token='x'.repeat(43);
function cacheFixture() {
  const fixture={state:null, finishes:0, unavailable:false};
  fixture.request=async (path, options)=>{
    assert.equal(options.headers['x-radar-x-cache-token'],token);
    const args=JSON.parse(options.body);
    if(path.endsWith('/claim_trends_radar_x_posts')){
      if(!fixture.state){fixture.state={state:'pending'};fixture.owner=args.p_attempt;return Response.json({state:'owner'});}
      return Response.json(fixture.state);
    }
    assert.equal(path,'rpc/finish_trends_radar_x_posts');
    assert.equal(args.p_attempt,fixture.owner);
    fixture.finishes++;
    if(fixture.unavailable)throw Error('fixture storage timeout');
    fixture.state={state:args.p_outcome,posts:args.p_posts,fetchedAt:'2026-12-01T12:00:00Z'};
    return Response.json(fixture.state);
  };
  return fixture;
}
const run=(request,fetchPosts)=>fetchCachedXPosts({topicId:'live-c3Rvcnk',title:'Story',token,request,fetchPosts,pendingTimeoutMs:1500});

test('separate serverless readers reuse a concurrent, successful empty X lookup', async()=>{
  const db=cacheFixture();
  let calls=0;
  const fetchPosts=async()=>{calls++;return [];};
  const result=await Promise.all([run(db.request,fetchPosts),run(db.request,fetchPosts)]);
  assert.equal(calls,1);
  assert.deepEqual(result.map(x=>x.cached).sort(),[false,true]);
  assert.deepEqual(await run(db.request,fetchPosts),{posts:[],fetchedAt:result[0].fetchedAt,cached:true});
});

test('storage must be authorized before a paid read; ambiguous reads cannot trigger a second search', async()=>{
  const db=cacheFixture();
  await assert.rejects(fetchCachedXPosts({token:'invalid',request:db.request,fetchPosts:()=>assert.fail()}),/Configure/);
  await assert.rejects(run(async()=>{throw Error('unavailable');},()=>assert.fail()),/authorized/);
  let calls=0;
  const lookup=async()=>{calls++;throw Error('connection closed after dispatch');};
  await assert.rejects(run(db.request,lookup),/connection closed/);
  await assert.rejects(run(db.request,lookup),/needs review/);
  assert.equal(calls,1);
});

test('overlapping cross-instance clicks wait for a slower upstream result',async()=>{
  const db=cacheFixture();
  let calls=0;
  const fetchPosts=async()=>{ calls++; await delay(950); return [{id:'1'}]; };
  const [first,second]=await Promise.all([run(db.request,fetchPosts),run(db.request,fetchPosts)]);
  assert.equal(calls,1);
  assert.deepEqual(first.posts,second.posts);
  assert.equal(second.cached,true);
});

test('only the database write may repeat after a paid result with uncertain persistence', async()=>{
  const db=cacheFixture(); db.unavailable=true;
  let calls=0;
  const lookup=async()=>{calls++;return [{id:'1',text:'example'}];};
  await assert.rejects(run(db.request,lookup),/confirmed in storage/);
  assert.equal(db.finishes,2);
  await assert.rejects(run(db.request,lookup),/in progress/);
  assert.equal(calls,1);
});

test('a positive result caps stored post examples at ten', async()=>{
  const db=cacheFixture();
  const {posts}=await run(db.request,async()=>Array.from({length:15},(_,i)=>({id:String(i)})));
  assert.equal(posts.length,10);
  assert.equal(db.state.posts.length,10);
});
