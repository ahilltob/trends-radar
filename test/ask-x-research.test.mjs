import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_LIMITS, runAskAgent } from '../server/ask-agent.mjs';

const observedAt = '2026-12-08T01:00:00Z', runStartedAt = '2026-12-07T00:00:00Z';
const sample = {title:'SkyTrain',searchScope:'public',observation:{title:'SkyTrain',observedAt,runStartedAt,locationId:'x-ca',rank:3},
  window:{start:'2026-12-07T19:00:00Z',end:observedAt},
  posts:[{id:'123',username:'commuter',createdAt:'2026-12-07T21:30:00Z',text:'SkyTrain service closure near Central Station again!',substantive:true}]};
const report = {title:'Transit agency update',url:'https://transit.example/updates/closure',publishedAt:'2026-12-07T20:00:00Z',
  excerpt:'SkyTrain service around Central Station closed December 7 for repairs.'};
const future = {...report,title:'Another agency statement',url:'https://transit.example/next',publishedAt:'2026-12-08T01:01:00Z',excerpt:'After the observation came the future reopening.'};
const followup = {...report,title:'Another transit notice',url:'https://local.example/report'};
const xPage = {...report,url:'https://x.com/transitagency/status/997',title:'Reposted item'};
const discovered = (...pages)=>[{type:'web_search_call',status:'completed',action:{type:'search',sources:pages.map(({title,url})=>({title,url}))}}];
const generated = (...claims)=>[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({claims})}]}];
const pubSupport = {sourceId:1,quote:report.excerpt};
const postSupport = {sourceId:2,quote:'SkyTrain service closure near Central Station'};
const cause = {kind:'likely_trigger',statement:'Discussion of the SkyTrain closure may have kept the term in view on December 7.',support:[pubSupport,postSupport]};

async function run({postSample=sample,outputs,pages=[report],overrides={}}) {
  const calls=[],opened=[];
  const answer = await runAskAgent({question:'Why is this trending?',apiKey:'test-key',postSample,
    context:{mode:'live',source:'x',placeName:'Client-supplied place',topicTitle:'Unverified title',timeZone:'America/Toronto',asOf:observedAt},
    lookup:()=>assert.fail('no archive refresh for a post-based explanation'),
    readPages:async leads=>{opened.push(leads);return pages.filter(page=>leads.some(lead=>lead.url===page.url));},
    fetchImpl:async (_url,{body})=>{
      calls.push(JSON.parse(body));
      assert.ok(calls.length<=ASK_LIMITS.responses && outputs.length,'model request outside fixture');
      return Response.json({status:'completed',output:outputs.shift()});
    },...overrides});
  assert.equal(outputs.length,0);
  return {answer,calls,opened};
}

test('live X Why searches independent local news and post clues, then cites read publisher and sampled post',async()=>{
  const {answer,calls,opened}=await run({outputs:[discovered(report,future,xPage),generated(cause)],pages:[report,future,xPage]});
  const search=JSON.parse(calls[0].input[0].content), check=JSON.parse(calls[1].input[0].content);
  assert.deepEqual(calls[0].tools.map(t=>t.type),['web_search']);
  assert.equal(calls[0].tool_choice,'required');
  assert.equal(calls[0].max_tool_calls,2);
  assert.match(calls[0].instructions,/independent search/);
  assert.match(calls[0].instructions,/distinctive phrases mentioned in the posts/);
  assert.equal(search.independentQuery,'SkyTrain Canada December 7, 2026');
  assert.equal(search.postClues[0].text,sample.posts[0].text);
  assert.deepEqual(search.postWindow,sample.window);
  assert.equal(search.localRunStartDate,'December 6, 2026');
  assert.equal(search.runStartedAt,runStartedAt);
  assert.equal(search.observedAt,observedAt);
  assert.deepEqual(opened[0].map(lead=>lead.url),[report.url,future.url]);
  assert.deepEqual(check.sources.map(source=>source.type),['publisher','sampled_post']);
  assert.doesNotMatch(JSON.stringify(check),/future reopening/);
  assert.match(calls[1].instructions,/cannot explain its start/);
  assert.equal(calls[1].tools,undefined);
  assert.equal(answer.evidenceType,'x_research');
  assert.equal(answer.researchStatus,'explained');
  assert.equal(answer.answer,cause.statement+' [1] [2]');
  assert.deepEqual(answer.sources.map(source=>source.url),[report.url,'https://x.com/i/web/status/123']);
  assert.deepEqual(answer.researchContext.articles,[report]);
});

test('mixed meanings and unrelated posts can yield cited context without a claim about the ranking',async()=>{
  const {answer}=await run({outputs:[discovered(report),generated(
    {...cause,support:[pubSupport]},
    {kind:'reported_context',statement:'The transit agency closed service for repairs on December 7.',support:[pubSupport]},
    {kind:'discussion',statement:'service closure near Central Station',support:[postSupport]})]});
  assert.equal(answer.researchStatus,'context');
  assert.equal(answer.partial,true);
  assert.match(answer.answer,/closed service for repairs on December 7\. \[1\]/);
  assert.match(answer.answer,/One sampled post discusses service closure near Central Station\. \[2\]/);
  assert.match(answer.answer,/does not establish/);
  assert.doesNotMatch(answer.answer,/may have kept|wrote,/);
});

test('a mismatched, invented or post-only passage cannot establish the event',async()=>{
  const {answer}=await run({outputs:[discovered(report),generated(
    {...cause,support:[pubSupport,{...postSupport,quote:'Never in this sample'}]},
    {...cause,support:[postSupport]},
    {kind:'reported_context',statement:'A train crashed.',support:[postSupport]})]});
  assert.equal(answer.researchStatus,'inconclusive');
  assert.deepEqual(answer.sources,[]);
  assert.doesNotMatch(answer.answer,/train crashed|may have kept/);
});

test('sharing the same person across different stories recovers the publisher fact from a rejected trigger',async()=>{
  const postSample={...sample,observation:{...sample.observation,title:'Modi'},
    posts:[{...sample.posts[0],text:'Narendra Modi answered questions about water distribution.'}]};
  const page={...report,title:'Report on the invitation',excerpt:'Narendra Modi accepted an invitation to a summit on December 7.'};
  const {answer}=await run({postSample,pages:[page],outputs:[discovered(page),generated({kind:'likely_trigger',
    statement:'The summit likely drove the ranking.',support:[{sourceId:1,quote:page.excerpt},{sourceId:2,quote:postSample.posts[0].text}]})]});
  assert.equal(answer.researchStatus,'context');
  assert.deepEqual(answer.sources.map(source=>source.url),[page.url]);
  assert.match(answer.answer,/accepted an invitation to a summit/);
  assert.doesNotMatch(answer.answer,/likely drove|water distribution/);
});

test('a failed read can recover with a different publisher within the call and action budgets',async()=>{
  const failed={url:'https://news.example/paywall',title:'Search result alone'};
  const {answer,calls}=await run({outputs:[discovered(failed),discovered(followup),generated(cause)],pages:[followup]});
  assert.deepEqual(calls.map(call=>call.max_tool_calls),[2,2,undefined]);
  assert.equal(answer.researchStatus,'explained');
  assert.equal(answer.sources[0].url,followup.url);
  assert.ok(!answer.answer.includes(failed.title));
});

test('no sampled posts still permits dated publisher context and no invented post corroboration',async()=>{
  const {answer}=await run({postSample:{...sample,posts:[]},outputs:[discovered(report),generated(cause,
    {kind:'reported_context',statement:'The agency said service near Central Station closed for repairs.',support:[pubSupport]})]});
  assert.equal(answer.researchStatus,'context');
  assert.deepEqual(answer.sources.map(source=>source.url),[report.url]);
});

test('if no publisher is readable, summarize backed discussion and keep cause unverified',async()=>{
  const {answer}=await run({pages:[],outputs:[discovered(future),discovered(future),generated(
    {kind:'discussion',statement:'SkyTrain service closure',support:[{...postSupport,sourceId:1}]})]});
  assert.equal(answer.researchStatus,'context');
  assert.deepEqual(answer.sources.map(source=>source.url),['https://x.com/i/web/status/123']);
  assert.match(answer.answer,/One sampled post discusses SkyTrain service closure/);
  assert.match(answer.answer,/could not verify a specific event/);
});
