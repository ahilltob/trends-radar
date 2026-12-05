import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGoogleFeed } from '../server/google.mjs';
import { createXClient } from '../server/x.mjs';

test('Google keeps the requested metro identity and reads topic titles from the RSS item', () => {
  const feed = '<rss xmlns:ht="https://trends.google.com/trending/rss" xmlns:atom="http://www.w3.org/2005/Atom"><channel>'
    + '<atom:link href="https://trends.google.com/trending/rss?geo=505" rel="self" type="application/rss+xml"/>'
    + '<item><title>Earth &amp; Moon</title><ht:approx_traffic>500+</ht:approx_traffic>'
    + '<ht:news_item><ht:news_item_title>A different headline</ht:news_item_title></ht:news_item></item>'
    + '</channel></rss>';
  assert.deepEqual(parseGoogleFeed(feed, '505'), [{title:'Earth & Moon', searchVolume:'500+'}]);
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

test('X recent search requests the timestamp and expands the post author', async () => {
  const client = createXClient({enabled:true, token:'fixture', fetchImpl:async url => {
    assert.equal(url.pathname, '/2/tweets/search/recent');
    assert.equal(url.searchParams.get('post.fields'), 'created_at');
    assert.equal(url.searchParams.get('expansions'), 'author_id');
    assert.equal(url.searchParams.get('user.fields'), 'name,username');
    return Response.json({
      data:[{id:'1', text:'Aurora', author_id:'2', created_at:'2026-12-01T16:00:00Z'}],
      includes:{users:[{id:'2', name:'Fixture Author', username:'fixture'}]}
    });
  }});
  const [post] = await client.fetchPosts('Aurora');
  assert.equal(post.author,'Fixture Author');
  assert.equal(post.createdAt,'2026-12-01T16:00:00Z');
});
