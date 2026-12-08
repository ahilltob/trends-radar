import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { RadarStore,topicId } from '../server/store.mjs';
import { createXPostReader } from '../server/x-post-reader.mjs';
import { createXClient, xPostRegion } from '../server/x.mjs';

const time = n => new Date(Date.UTC(2026,11,8,0,n)).toISOString();
const toronto = {id:'toronto',name:'Toronto',country_code:'CA',full_name:'Toronto, Ontario',place_type:'city'};
const post = n => ({id:String(n),text:'Example at '+n,createdAt:time(n),place:toronto});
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

test('post text is decoded once on live and regional cache reads, including literal entity examples',async t=>{
  const {store}=fixture();
  const raw={...post(179),text:'R&amp;D &#x3c;update&#62; and literal &amp;amp;'};
  const fetchPosts=t.mock.fn(async()=>[raw]);
  const read=createXPostReader({env,store,xClient:{fetchPosts},now:()=>Date.parse(time(185))});
  const selection={placeId:'CA',observedAt:time(180)};
  const expected={...raw,text:'R&D <update> and literal &amp;'};
  assert.deepEqual((await read(id,selection)).posts,[expected]);
  assert.deepEqual((await read(id,selection)).posts,[expected]);
  const [saved]=store.savedXPosts.values();
  assert.deepEqual(saved.posts,[raw]);
  store.savedXPosts.clear();
  store.savedXPosts.set(id,saved);
  assert.deepEqual((await read(id,{...selection,mode:'replay',asOf:time(185)})).posts,[]);
  assert.equal(fetchPosts.mock.callCount(),1);
});

test('worldwide and old two-country batches cannot substitute for regional evidence in live or replay',async ()=>{
  const {reader,paid,store}=fixture();
  store.savedXPosts.set(id,{fetchedAt:time(184),posts:[post(0),post(179),post(181)]});
  const result=await reader()(id,{placeId:'CA',observedAt:time(180),savedOnly:true});
  assert.deepEqual(result.posts,[]);
  assert.equal(result.fetchedAt,null);
  assert.deepEqual((await reader()(id,{placeId:'x-ca',observedAt:time(180),savedOnly:true})).posts,[]);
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

function regionalKey() {
  return 'live-episode_'+createHash('sha256').update(JSON.stringify([id,'x-ca',time(120)])).digest('hex');
}

test('an old two-country zero permits one new regional search, with no fabricated earlier replay',async()=>{
  const {store,reader,paid}=fixture();
  store.savedXPosts.set(regionalKey(),{posts:[],fetchedAt:time(181)});
  const at={placeId:'CA',observedAt:time(180)};
  const saved=await reader()(id,{...at,savedOnly:true});
  assert.equal(saved.searchScope,'regional');
  assert.deepEqual(saved.posts,[]);
  assert.equal(saved.fetchedAt,null);
  await assert.rejects(reader({})(id,at),/collection is off/);
  assert.equal(paid(),0);
  const first=await reader()(id,at);
  assert.equal(first.searchScope,'regional');
  assert.deepEqual(first.posts,[post(179)]);
  assert.deepEqual(await reader()(id,at),{...first,cached:true});
  assert.equal(paid(),1);
  assert.deepEqual(await reader()(id,{...at,mode:'replay',asOf:time(182)}),saved);
  assert.equal((await reader()(id,{...at,mode:'replay',asOf:time(186)})).searchScope,'regional');
});

test('old episode and topic samples never appear as locally searched posts',async()=>{
  const {store,reader,paid}=fixture();
  for (const key of [id,regionalKey()]) {
    store.savedXPosts.clear();
    store.savedXPosts.set(key,{posts:[post(175)],fetchedAt:time(181)});
    const saved=await reader()(id,{placeId:'CA',observedAt:time(180),savedOnly:true});
    assert.deepEqual(saved.posts,[]);
    assert.equal(saved.fetchedAt,null);
  }
  assert.equal(paid(),0);
});

test('an empty regional lookup is shared, including after restart, without another dispatch',async t=>{
  const {store}=fixture();
  const fetchPosts=t.mock.fn(async()=>[]);
  const shared=()=>createXPostReader({env,store,xClient:{fetchPosts},now:()=>Date.parse(time(185))});
  const options={placeId:'CA',observedAt:time(180)};
  store.savedXPosts.set(regionalKey(),{posts:[],fetchedAt:time(181)});
  const reader=shared();
  const [first,other]=await Promise.all([reader(id,options),reader(id,options)]);
  assert.deepEqual(first.posts,[]);
  assert.equal(first.searchScope,'regional');
  assert.deepEqual(other,{...first,cached:true});
  assert.deepEqual(await shared()(id,options),other);
  assert.equal(fetchPosts.mock.callCount(),1);
});

test('old unresolved charges and unexpired cooldowns cannot be bypassed by the broader search',async()=>{
  const {store,reader,paid}=fixture();
  const at={placeId:'CA',observedAt:time(180)};
  for (const key of [regionalKey(),regionalKey().replace('live-episode_','live-public_'),id]) {
    for (const state of ['uncertain','pending','retry']) {
      store.savedXPosts.clear();
      store.savedXPosts.set(key,{state,retryAt:time(200)});
      await assert.rejects(reader()(id,at),error=>error.status===503);
      assert.equal((await reader()(id,{...at,savedOnly:true})).fetchedAt,null);
    }
  }
  assert.equal(paid(),0);
  store.savedXPosts.set(id,{state:'retry',retryAt:time(181)});
  assert.equal((await reader()(id,at)).searchScope,'regional');
  assert.equal(paid(),1);
});

for (const firstScope of ['Canada','Ontario','concurrent']) {
test('Canada and Ontario share one national sample with '+firstScope+' first',async t=>{
  const {store}=fixture();
  const vancouver = {id:'van',name:'Vancouver',full_name:'Vancouver, BC',country_code:'CA',place_type:'city'};
  const hamilton = {id:'ham',name:'Hamilton',full_name:'Hamilton, ON',country_code:'CA',place_type:'city'};
  const fetchPosts = t.mock.fn(async()=>[post(179),{...post(178),place:vancouver}, {...post(177),place:undefined},
    {...post(176),place:hamilton}]);
  const read = createXPostReader({env,store,xClient:{fetchPosts},now:()=>Date.parse(time(185))});
  const options = {placeId:'CA',observedAt:time(180)};
  const national = ()=>read(id,options);
  const ontario = ()=>read(id,{...options,postPlaceId:'CA-ON'});
  let canada, province;
  if (firstScope === 'concurrent') [canada,province] = await Promise.all([national(),ontario()]);
  else if (firstScope === 'Ontario') { province = await ontario(); canada = await national(); }
  else { canada = await national(); province = await ontario(); }
  assert.deepEqual(province.postRegion,{id:'CA-ON',name:'Ontario',kind:'province',country:'CA'});
  assert.equal(province.locationId,'x-ca');
  assert.deepEqual(province.posts.map(p=>p.id),['179','176']);
  assert.deepEqual(canada.posts.map(p=>p.id),['179','178','176']);
  assert.deepEqual(canada.postRegion,{id:'CA',name:'Canada',kind:'country',country:'CA'});
  assert.deepEqual((await ontario()).posts,province.posts);
  assert.deepEqual((await read(id,{...options,postPlaceId:'CA-ON',mode:'replay',asOf:time(184)})).posts,[]);
  assert.deepEqual((await read(id,{...options,postPlaceId:'CA-ON',mode:'replay',asOf:time(186)})).posts,province.posts);
  await assert.rejects(read(id,{...options,postPlaceId:'US-NY'}),/post region/);
  assert.equal(fetchPosts.mock.callCount(),1);
  assert.equal(fetchPosts.mock.calls[0].arguments[2].kind,'country');
  assert.equal(store.savedXPosts.size,1);
});
}

test('a stored subdivision-only batch serves that view and cannot stand in for country or sibling results',async()=>{
  const {reader,store,paid} = fixture();
  const options = {placeId:'CA',observedAt:time(180)};
  const key = 'live-geo_'+createHash('sha256').update(JSON.stringify([id,'x-ca',time(120),'CA-ON'])).digest('hex');
  store.savedXPosts.set(key,{posts:[post(170)],fetchedAt:time(181)});
  const read = reader();
  const province = await read(id,{...options,postPlaceId:'CA-ON'});
  assert.deepEqual(province.posts,[post(170)]);
  assert.equal(province.fetchedAt,time(181));
  assert.equal((await read(id,{...options,postPlaceId:'CA-QC',savedOnly:true})).fetchedAt,null);
  assert.equal((await read(id,{...options,savedOnly:true})).fetchedAt,null);
  assert.equal(paid(),0);
  const canada = await read(id,options);
  assert.deepEqual(canada.posts,[post(179)]);
  assert.equal(paid(),1);
  assert.deepEqual((await read(id,{...options,postPlaceId:'CA-ON',mode:'replay',asOf:time(182)})).posts,[post(170)]);
  store.savedXPosts.delete(key);
  assert.deepEqual((await read(id,{...options,postPlaceId:'CA-ON',savedOnly:true})).posts,[post(179)]);
});

test('a pending or ambiguous earlier subdivision request does not start a second dispatch for that view',async()=>{
  const {reader,store,paid}=fixture();
  const key='live-geo_'+createHash('sha256').update(JSON.stringify([id,'x-ca',time(120),'CA-ON'])).digest('hex');
  const options={placeId:'CA',postPlaceId:'CA-ON',observedAt:time(180)};
  for (const state of ['uncertain','pending','retry']) {
    store.savedXPosts.set(key,{state,retryAt:time(200)});
    await assert.rejects(reader()(id,options),err=>err.status === 503);
  }
  assert.equal(paid(),0);
});

test('oversized geographic queries reject before any collection and moderately long city topics still require a city tag',async t=>{
  const {store}=fixture();
  const oversized = 'a'.repeat(510);
  store.apply({type:'feed',source:'x',locationId:'x-ca',time:time(180),rows:[{title:oversized}]});
  const fetchPosts=t.mock.fn(async()=>[]);
  const read=createXPostReader({env,store,xClient:{fetchPosts},now:()=>Date.parse(time(185))});
  await assert.rejects(read(topicId(oversized),{placeId:'CA',observedAt:time(180)}),/too long/);
  assert.equal(fetchPosts.mock.callCount(),0);
  const client=createXClient({enabled:true,token:'fixture',fetchImpl:async url=>{
    assert.ok(url.searchParams.get('query').length <= 512);
    return Response.json({data:[{id:'1',text:'Example',geo:{place_id:'albany'}}],
      includes:{places:[{id:'albany',name:'Albany',full_name:'Albany, NY',place_type:'city',country_code:'US'}]}});
  }});
  const result=await client.fetchPosts('a'.repeat(475),{start:time(0),end:time(180)},xPostRegion('x-new-york-city'));
  assert.deepEqual(result,[]);
});

test('New York State and City have distinct queries and require corresponding returned place metadata',async()=>{
  const tag = (id,name,full_name,place_type='city',country_code='US')=>({id,name,full_name,place_type,country_code});
  const places = [tag('man','Manhattan','Manhattan, NY'),tag('alb','Albany','Albany, New York'),
    tag('state','New York','New York, USA','admin'),tag('wrong','New York','New York, Texas'),
    tag('missing','New York','New York, USA'),tag('nj','Newark','Newark, NJ')];
  const queries = [];
  const client = createXClient({enabled:true,token:'fixture',fetchImpl:async url=>{
    queries.push(url.searchParams.get('query'));
    return Response.json({data:places.map((p,i)=>({id:String(i+1),text:'Example',geo:{place_id:p.id}})),includes:{places}});
  }});
  const window = {start:time(60),end:time(180)};
  const state = await client.fetchPosts('Example',window,xPostRegion('x-us','US-NY'));
  const city = await client.fetchPosts('Example',window,xPostRegion('x-new-york-city'));
  assert.match(queries[0],/place_country:US/);
  assert.equal(queries[0],'"Example" place_country:US -is:retweet');
  assert.match(queries[1],/place:"Manhattan"/);
  assert.deepEqual(state.map(p=>p.place.id),['man','alb','state']);
  assert.deepEqual(city.map(p=>p.place.id),['man']);
});
