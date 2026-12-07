import test from 'node:test';
import assert from 'node:assert/strict';
import { findAskEpisode, readAskCache, writeAskCache } from '../server/ask-cache.mjs';

const poll = time=>'2026-12-06T'+time+':00.000Z';
const context = {mode:'live',country:'CA',source:'x',topicId:'live-topic'};
const row = {title:'#TransitNow',topicId:context.topicId,source:'x',place:'Canada',placeId:'CA',locationId:'x-canada',
  runStartedAt:poll('18:00'),rank:1,rankAt:poll('20:00'),lastSeenAt:poll('20:00'),firstSeenAt:poll('18:00'),firstRank:3};
const source = {title:'#TransitNow · X · Canada',topicId:row.topicId,source:'x',placeId:'CA',time:row.firstSeenAt};
const options = {question:'Why is this trending?',context,
  lookup:async()=>({kind:'topic_history',rows:[row],sources:[source]})};
const page = {url:'https://example.org/council-vote',title:'Council meeting this evening',
  publishedAt:'2026-12-05',excerpt:'Council votes on extended evening service at its December 6 meeting.'};
const researchContext = {topic:row.title, articles:[page]};
const claims = [{kind:'likely_trigger',statement:'The upcoming transit vote likely drew attention.',
  support:[{sourceId:1,quote:page.excerpt}]}];
const env = {RADAR_READ_TOKEN:'x'.repeat(43)};

test('canonical Why shares a verified episode across ranks and named variants, then misses after re-entry', async () => {
  const initial = await findAskEpisode(options);
  const current = {...row,lastSeenAt:poll('21:00'),rankAt:poll('21:00'),rank:3};
  const lookup = async()=>({rows:[current],sources:[source]});
  const again = await findAskEpisode({...options,lookup,question:'Why is #TransitNow trending?'});
  assert.match(initial.key,/^[a-f0-9]{64}$/);
  assert.equal(again.key,initial.key);
  assert.equal(again.row.rank,3);
  const latest = await findAskEpisode({...options,lookup:async()=>({rows:[{...current,runStartedAt:poll('21:00')}],sources:[source]})});
  assert.notEqual(latest.key,initial.key);
  assert.equal(await findAskEpisode({...options,question:'Why is #Other trending?',lookup}),null);
});

test('cache never shares across stale, ambiguous or unmatched live scope', async () => {
  for (const change of [{placeId:'CA-ON'},{topicId:'other'},{source:'both'},{mode:'replay'}]) {
    assert.equal(await findAskEpisode({...options,context:{...context,...change}}),null);
  }
  for (const change of [{runStartedAt:null},{rank:null},{rankAt:poll('22:00')},{latestAttemptFailed:true}]) {
    assert.equal(await findAskEpisode({...options,lookup:async()=>({rows:[{...row,...change}],sources:[source]})}),null);
  }
  assert.equal(await findAskEpisode({...options,question:'What is the campaign about?',lookup:()=>assert.fail()}),null);
});

test('stores only verified publisher claims, returns the winner, and never persists a feed rank or chat history', async () => {
  const episode = await findAskEpisode(options);
  let payload;
  const request = async (url,init)=>{
    const args = JSON.parse(init.body);
    assert.equal(args.p_key,episode.key);
    assert.equal(init.headers['x-radar-read-token'],env.RADAR_READ_TOKEN);
    if (url === 'rpc/write_trends_radar_ask_cache') {
      payload = args.p_payload;
      assert.ok(args.p_quality > 50);
    } else assert.equal(url,'rpc/read_trends_radar_ask_cache');
    return Response.json(payload);
  };
  const rich = {...researchContext,history:'private',articles:[{...page,session:'private'}]};
  const written = await writeAskCache({episode,env,request,claims,researchContext:rich});
  assert.equal(written.explanation.answer,claims[0].statement+' [1]');
  assert.deepEqual(payload,{claims,researchContext});
  assert.deepEqual(await readAskCache({episode,env,request}),written);
  assert.doesNotMatch(JSON.stringify(payload),/private|rank|live-topic/);
});

test('unverified, background-only and wrong-topic claims are never shared; unavailable cache falls back', async () => {
  const episode = await findAskEpisode(options);
  const deps = {episode,env,request:()=>assert.fail('unexpected write')};
  for (const altered of [[{...claims[0],kind:'background'}],[{...claims[0],support:[{sourceId:1,quote:'unverified text from another page'}]}]]) {
    assert.equal(await writeAskCache({...deps,claims:altered,researchContext}),null);
  }
  assert.equal(await writeAskCache({...deps,claims,researchContext:{...researchContext,topic:'#Other'}}),null);
  assert.equal(await readAskCache({...deps,request:async()=>Response.json({claims:[],researchContext})}),null);
  assert.equal(await readAskCache({...deps,request:async()=>{throw new Error('RPC unavailable');}}),null);
});
