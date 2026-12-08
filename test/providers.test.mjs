import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGoogleFeed } from '../server/google.mjs';
import { createXClient, xPostRegion } from '../server/x.mjs';

test('Google keeps the requested metro identity and reads topic titles from the RSS item', () => {
  const feed = '<rss xmlns:ht="https://trends.google.com/trending/rss" xmlns:atom="http://www.w3.org/2005/Atom"><channel>'
    + '<atom:link href="https://trends.google.com/trending/rss?geo=505" rel="self" type="application/rss+xml"/>'
    + '<item><title>Earth &amp; Moon</title><ht:approx_traffic>500+</ht:approx_traffic>'
    + '<description>Related searches about the lunar mission</description>'
    + '<ht:news_item><ht:news_item_title>B: A different headline &amp; context</ht:news_item_title></ht:news_item>'
    + '<ht:news_item><ht:news_item_title>A: Another headline</ht:news_item_title></ht:news_item>'
    + '<ht:news_item><ht:news_item_title>A: Another headline</ht:news_item_title></ht:news_item>'
    + '<media:group><ht:news_item_title>Unrelated nested item</ht:news_item_title></media:group></item>'
    + '</channel></rss>';
  assert.deepEqual(parseGoogleFeed(feed, '505'), [{title:'Earth & Moon', searchVolume:'500+',
    context:'Related searches about the lunar mission\nA: Another headline\nB: A different headline & context'}]);
  assert.throws(() => parseGoogleFeed(feed, 'US'), /505 feed for US/);
  assert.deepEqual(parseGoogleFeed('<rss><channel/></rss>', 'CA'), []);
  assert.throws(() => parseGoogleFeed('<html>Temporarily unavailable</html>', 'CA'), /invalid RSS/);
});

test('X requires a confirmed city, and recognizes Halifax only when a dedicated Canadian feed is present', async () => {
  const locations = [
    {woeid:12, name:'Halifax', country_code:'US', place_type:'town'},
    {woeid:13, name:'Québec', country_code:'CA', place_type:'country'},
    {woeid:14, name:'Toronto', country_code:'CA', place_type:'town'},
  ];
  const requests=[];
  const fetchImpl=async url => {
    requests.push(url.pathname);
    if(url.pathname==='/2/trends/locations') return Response.json({data:locations});
    assert.equal(url.pathname,'/2/trends/by/woeid/14');
    return Response.json({data:[{trend_name:'#NorthernLights', tweet_count:500}]});
  };
  const client=createXClient({enabled:true, token:'fixture', fetchImpl});
  const cities=await client.fetchLocations();
  assert.deepEqual(cities.map(c=>c.name),['Toronto']);
  assert.deepEqual(await client.fetchTrends(cities[0]),[{title:'#NorthernLights',tweetCount:500}]);
  await assert.rejects(client.fetchTrends({id:'x-halifax',woeid:12}),/verified X trend feed/);
  assert.deepEqual(requests,['/2/trends/locations','/2/trends/by/woeid/14']);
  locations.push({woeid:15, name:'Halifax',country_code:'CA',place_type:'town'});
  const fresh=createXClient({enabled:true,token:'fixture',fetchImpl});
  assert.ok((await fresh.fetchLocations()).some(c=>c.id==='x-halifax' && c.woeid===15));
});


test('X resolves both national feeds separately from cities and verifies the returned scope', async () => {
  const confirmed = [
    {woeid:41, name:'Canada', country_code:'CA', place_type:'country'},
    {woeid:42, name:'United States', country_code:'US', place_type:'country'},
    {woeid:43, name:'Ottawa', country_code:'CA', place_type:'town'},
    {woeid:44, name:'Canada', country_code:'CA', place_type:'town'},
  ];
  let mismatch = false;
  const client = createXClient({enabled:true, token:'fixture', fetchImpl:async url => {
    if (url.pathname === '/2/trends/locations') return Response.json({data:confirmed});
    const location = confirmed.find(place => url.pathname === '/2/trends/by/woeid/'+place.woeid);
    assert.ok(location);
    return Response.json({data:[{trend_name:'Fixture trend'}], meta:{
      location: mismatch ? {...location, place_type:'town'} : location
    }});
  }});
  const locations = await client.fetchLocations();
  assert.deepEqual(locations.map(({id,kind,woeid})=>[id,kind,woeid]),[
    ['x-ca','country',41],['x-us','country',42],['x-ottawa','city',43],
  ]);
  for (const location of locations) {
    assert.deepEqual(await client.fetchTrends(location),[{title:'Fixture trend'}]);
  }
  mismatch = true;
  await assert.rejects(client.fetchTrends(locations[0]),/different location/);
});

test('X recent search verifies the returned post location alongside its author and timestamp', async () => {
  const client = createXClient({enabled:true, token:'fixture', fetchImpl:async url => {
    assert.equal(url.pathname, '/2/tweets/search/recent');
    assert.equal(url.searchParams.get('post.fields'), 'created_at,geo');
    assert.equal(url.searchParams.get('expansions'), 'author_id,geo.place_id');
    assert.equal(url.searchParams.get('query'), '"Aurora" place_country:CA -is:retweet');
    assert.equal(url.searchParams.get('user.fields'), 'name,username');
    return Response.json({
      data:[{id:'1', text:'Aurora', author_id:'2', created_at:'2026-12-01T16:00:00Z',geo:{place_id:'p1'}},
        {id:'4',text:'Aurora without a geotag',author_id:'2'}, {id:'5',text:'Aurora elsewhere',geo:{place_id:'p2'}}],
      includes:{users:[{id:'2', name:'Fixture Author', username:'fixture'}],
        places:[{id:'p1',name:'Toronto',full_name:'Toronto, Ontario',country_code:'CA',place_type:'city'},
          {id:'p2',name:'Buffalo',full_name:'Buffalo, NY',country_code:'US',place_type:'city'}]}
    });
  }});
  const posts = await client.fetchPosts('Aurora',{start:'2026-12-01T15:00:00Z',end:'2026-12-01T17:00:00Z'},xPostRegion('x-ca'));
  assert.deepEqual(posts.map(p=>p.id),['1']);
  const [post] = posts;
  assert.equal(post.author,'Fixture Author');
  assert.equal(post.createdAt,'2026-12-01T16:00:00Z');
});

test('X can resolve the documented legacy directory, including a dedicated Canadian Halifax', async () => {
  const paths = [];
  const client = createXClient({enabled:true, token:'fixture', fetchImpl:async url => {
    paths.push(url.pathname);
    if (url.pathname === '/2/trends/locations') return new Response('',{status:404});
    assert.equal(url.pathname,'/1.1/trends/available.json');
    return Response.json([
      {woeid:10,name:'Halifax',countryCode:'GB',placeType:{name:'Town'}},
      {woeid:12,name:'Halifax',countryCode:'CA',placeType:{name:'Town'}},
      {woeid:13,name:'Toronto',countryCode:'CA',placeType:{name:'Town'}},
      {woeid:14,name:'United States',countryCode:'US',placeType:{name:'Country'}},
    ]);
  }});
  assert.deepEqual((await client.fetchLocations()).map(p=>p.id),['x-us','x-toronto','x-halifax']);
  assert.equal(client.directoryMethod(),'legacy-directory');
  await client.fetchLocations();
  assert.equal(paths.length,2);
});

test('X directory authentication, credit, rate and service failures stop the cycle', async () => {
  for (const [primary,legacy] of [[401],[402],[403],[429],[500],[404,401],[404,402],[404,429],[404,500]]) {
    const statuses = legacy ? [primary,legacy] : [primary];
    const calls = [];
    const client = createXClient({enabled:true, token:'fixture', fetchImpl:async url => {
      calls.push(url.pathname);
      return new Response('',{status:statuses[calls.length-1]});
    }});
    await assert.rejects(client.fetchLocations());
    assert.deepEqual(calls,['/2/trends/locations','/1.1/trends/available.json'].slice(0,statuses.length));
  }
});

test('directory fallback persists only confirmed feed scopes and reuses each paid list', async () => {
  const ids = [];
  const byId = new Map([
    ['23424775',{data:[{trend_name:'Canada topic'}],meta:{location:{woeid:23424775,country_code:'CA',place_type:'country',name:'Canada'}}}],
    ['23424977',{data:[],meta:{location:{woeid:23424977}}}],
    ['4118',{data:[{trend_name:'Toronto topic'}]}],
    ['3534',{data:[{trend_name:'Wrong place'}],meta:{location:{woeid:23424977}}}],
    ['8676',{data:[]}],
    ['8775',{data:[{trend_name:'Partial'}],errors:[{detail:'Incomplete'}]}],
    ['9807',{errors:[{detail:'Missing data'}]}],
    ['2388929',{data:[{trend_name:'Dallas only'}],meta:{location:{woeid:2388929,name:'Dallas'}}}],
  ]);
  const client=createXClient({enabled:true,token:'fixture',fetchImpl:async url=>{
    if (url.pathname==='/2/trends/locations') return new Response('',{status:404});
    if (url.pathname==='/1.1/trends/available.json') return new Response('',{status:403});
    assert.match(url.pathname,/^\/2\/trends\/by\/woeid\/\d+$/);
    const id=url.pathname.split('/').at(-1);
    ids.push(id);
    return byId.has(id) ? Response.json(byId.get(id)) : new Response('',{status:404});
  }});
  const places=await client.fetchLocations();
  assert.equal(client.directoryMethod(),'feed-response');
  assert.deepEqual(places.map(p=>p.id),['x-ca','x-us','x-toronto']);
  assert.equal(client.verificationIssue().skipped,20);
  assert.equal(new Set(ids).size,23);
  assert.equal(ids.length,23);
  for (const [index,place] of places.entries()) {
    assert.ok(Number.isFinite(Date.parse(client.observedAt(place))));
    assert.deepEqual(await client.fetchTrends(place),[[{title:'Canada topic'}],[],[{title:'Toronto topic'}]][index]);
  }
  assert.equal(ids.length,23);
  await assert.rejects(client.fetchTrends({id:'x-halifax',woeid:123}),/verified X trend feed/);
});
