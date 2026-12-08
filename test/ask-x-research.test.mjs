import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_LIMITS, runAskAgent } from '../server/ask-agent.mjs';

const observedAt = '2026-12-08T01:00:00Z', runStartedAt = '2026-12-07T00:00:00Z';
const sample = {title:'SkyTrain',searchScope:'regional',observation:{title:'SkyTrain',observedAt,runStartedAt,locationId:'x-ca',rank:3},
  window:{start:'2026-12-07T19:00:00Z',end:observedAt},
  posts:[{id:'123',username:'commuter',createdAt:'2026-12-07T21:30:00Z',text:'SkyTrain service closure near Central Station again!',substantive:true}]};
const report = {title:'Transit agency update',url:'https://transit.example/updates/closure',publishedAt:'2026-12-07T20:00:00Z',
  excerpt:'SkyTrain service around Central Station closed December 7 for repairs.'};
const future = {...report,title:'Another agency statement',url:'https://transit.example/next',publishedAt:'2026-12-08T01:01:00Z',excerpt:'After the observation came the future reopening.'};
const followup = {...report,title:'Another transit notice',url:'https://local.example/report'};
const xPage = {...report,url:'https://x.com/transitagency/status/997',title:'Reposted item'};
const discovered = (...pages)=>[{type:'web_search_call',status:'completed',action:{type:'search',sources:pages.map(({title,url})=>({title,url}))}}];
const generated = (...claims)=>[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({claims})}]}];
const pubSupport = {sourceId:1,passageId:1};
const postSupport = {sourceId:2,passageId:1};
const cause = {kind:'likely_trigger',statement:'Discussion of the SkyTrain closure may have kept the term in view on December 7.',support:[pubSupport,postSupport]};
const reported = {kind:'reported_context',statement:'SkyTrain service around Central Station closed December 7 for repairs.',support:[pubSupport]};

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

test('live X Why uses regional posts as discovery clues and cites only the checked news',async()=>{
  const {answer,calls,opened}=await run({outputs:[discovered(report,future,xPage),generated(cause,reported)],pages:[report,future,xPage]});
  const search=JSON.parse(calls[0].input[0].content), check=JSON.parse(calls[1].input[0].content);
  assert.deepEqual(calls[0].tools.map(t=>t.type),['web_search']);
  assert.equal(calls[0].tool_choice,'required');
  assert.equal(calls[0].max_tool_calls,2);
  assert.match(calls[0].instructions,/independent search/);
  assert.match(calls[0].instructions,/need not mention the selected region/);
  assert.equal(search.independentQuery,'SkyTrain December 7, 2026');
  assert.equal(search.postClues[0].text,sample.posts[0].text);
  assert.deepEqual(search.postWindow,sample.window);
  assert.equal(search.localRunStartDate,'December 6, 2026');
  assert.equal(search.runStartedAt,runStartedAt);
  assert.equal(search.observedAt,observedAt);
  assert.deepEqual(opened[0].map(lead=>lead.url),[report.url,future.url]);
  assert.deepEqual(check.sources.map(source=>source.type),['publisher']);
  assert.doesNotMatch(JSON.stringify(check),/future reopening/);
  assert.match(calls[1].instructions,/cannot explain its start/);
  assert.equal(calls[1].tools,undefined);
  assert.equal(answer.evidenceType,'x_research');
  assert.equal(answer.researchStatus,'context');
  assert.equal(answer.answer,reported.statement+' [1]');
  assert.deepEqual(answer.sources.map(source=>source.url),[report.url]);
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
  assert.deepEqual(answer.sources.map(source=>source.url),[report.url]);
  assert.doesNotMatch(answer.answer,/post|sample|establish|ranking|may have kept|wrote,/i);
});

test('a model-generated ranking disclaimer cannot turn sampled posts into references',async()=>{
  const disclaimer = {kind:'reported_context',statement:'The sampled X posts do not establish that this news drove the ranking.',
    support:[pubSupport]};
  const {answer} = await run({outputs:[discovered(report),generated(reported,disclaimer)]});
  assert.equal(answer.answer,reported.statement+' [1]');
  assert.deepEqual(answer.sources,[{url:report.url,title:report.title}]);
});

test('a mismatched, invented or post-only passage cannot establish the event',async()=>{
  const {answer}=await run({outputs:[discovered(report),generated(
    {...cause,support:[pubSupport,{...postSupport,passageId:999}]},
    {...cause,support:[postSupport]},
    {kind:'reported_context',statement:'A train crashed.',support:[postSupport]})]});
  assert.equal(answer.researchStatus,'inconclusive');
  assert.deepEqual(answer.sources,[]);
  assert.doesNotMatch(answer.answer,/train crashed|may have kept/);
});

test('sharing a person with a regional post cannot turn a publisher fact into a ranking claim',async()=>{
  const postSample={...sample,observation:{...sample.observation,title:'Modi'},
    posts:[{...sample.posts[0],text:'Narendra Modi answered questions about water distribution.'}]};
  const page={...report,title:'Report on the invitation',excerpt:'Narendra Modi accepted an invitation to a summit on December 7.'};
  const {answer}=await run({postSample,pages:[page],outputs:[discovered(page),generated({kind:'likely_trigger',
    statement:'The summit likely drove the ranking.',support:[{sourceId:1,passageId:1},{sourceId:2,passageId:1}]},
    {kind:'reported_context',statement:page.excerpt,support:[{sourceId:1,passageId:1}]})]});
  assert.equal(answer.researchStatus,'context');
  assert.deepEqual(answer.sources.map(source=>source.url),[page.url]);
  assert.match(answer.answer,/accepted an invitation to a summit/);
  assert.doesNotMatch(answer.answer,/likely drove|water distribution/);
});

test('a failed read can recover with a different publisher within the call and action budgets',async()=>{
  const failed={url:'https://news.example/paywall',title:'Search result alone'};
  const {answer,calls}=await run({outputs:[discovered(failed),discovered(followup),generated(reported)],pages:[followup]});
  assert.deepEqual(calls.map(call=>call.max_tool_calls),[2,2,undefined]);
  assert.equal(answer.researchStatus,'context');
  assert.equal(answer.sources[0].url,followup.url);
  assert.ok(!answer.answer.includes(failed.title));
});

test('a mirror can lead to an original publisher page and only the page actually read is cited',async()=>{
  const original={...report,url:'https://transit.example.org/news/closure'};
  const wrapper={title:'A search mirror of an agency notice',url:'https://mirror.example.net/view?url='+encodeURIComponent(original.url)};
  const {answer,opened}=await run({outputs:[discovered(wrapper),generated(reported)],pages:[original]});
  assert.deepEqual(opened[0].map(lead=>lead.url),[original.url]);
  assert.deepEqual(answer.sources[0],{title:original.title,url:original.url});
  assert.doesNotMatch(JSON.stringify(answer),/mirror\.example\.net/);
});

test('an article updated after the selected instant is dropped before searching for an earlier report',async()=>{
  const rolling={...report,title:'Rolling transit update',updatedAt:'2026-12-07T20:23:00-05:00',
    excerpt:'SkyTrain service resumed after a later announcement was made.'};
  const earlier={...followup,updatedAt:'2026-12-07T17:46:00-07:00'};
  const {answer,calls,opened}=await run({outputs:[discovered(rolling),discovered(rolling,earlier),generated(reported)],pages:[rolling,earlier]});
  assert.deepEqual(opened.map(leads=>leads.map(lead=>lead.url)),[[rolling.url],[earlier.url]]);
  const check=JSON.parse(calls.at(-1).input[0].content);
  assert.equal(check.sources[0].updatedAt,earlier.updatedAt);
  assert.doesNotMatch(JSON.stringify(check),/later announcement/);
  assert.match(calls.at(-1).instructions,/event's actual local time zone/);
  assert.deepEqual(answer.researchContext.articles,[earlier]);
  assert.equal(answer.sources[0].url,earlier.url);
});

test('a date-only revision cannot establish what a rolling page said during the same day',async()=>{
  const rolling={...report,updatedAt:'2026-12-07',excerpt:'SkyTrain reopened at an unknown hour on the day of the observation.'};
  const earlier={...followup,updatedAt:'2026-12-06'};
  const {answer}=await run({outputs:[discovered(rolling),discovered(earlier),generated(reported)],pages:[rolling,earlier]});
  assert.deepEqual(answer.researchContext.articles,[earlier]);
  assert.equal(answer.sources[0].url,earlier.url);
});

test('no sampled posts still permits dated publisher context and no invented post corroboration',async()=>{
  const {answer}=await run({postSample:{...sample,posts:[]},outputs:[discovered(report),generated(cause,
    {kind:'reported_context',statement:'The agency said service near Central Station closed for repairs.',support:[pubSupport]})]});
  assert.equal(answer.researchStatus,'context');
  assert.deepEqual(answer.sources.map(source=>source.url),[report.url]);
});

test('without any readable news a regional post supplies neither an answer nor a reference',async()=>{
  const {answer}=await run({pages:[],outputs:[discovered(future),discovered(future)]});
  assert.equal(answer.researchStatus,'inconclusive');
  assert.deepEqual(answer.sources,[]);
  assert.doesNotMatch(answer.answer,/commuter|Central Station|sampled post|drove the ranking/i);
});

for (const stage of ['search','reader']) {
  test('the optional '+stage+' can time out while the first publisher and final synthesis keep their budget',async t=>{
    const old={...report,publishedAt:'2026-11-06T12:00:00Z'};
    let elapsed=0, optional;
    const durations=[], paid=[], received=[];
    t.mock.method(Date,'now',()=>1_900_000_000_000+elapsed);
    t.mock.method(AbortSignal,'timeout',duration=>{
      const controller=new AbortController();
      durations.push(duration);
      if (duration<ASK_LIMITS.timeoutMs) optional=controller;
      return controller.signal;
    });
    const failOnTimeout=signal=>{
      optional.abort(new DOMException('optional step timed out','TimeoutError'));
      assert.equal(signal.aborted,true);
      throw signal.reason;
    };
    const {answer}=await run({outputs:[],overrides:{
      usage:{start(name,web){paid.push({name,web});return {received(){received.push(name);}};}},
      fetchImpl:async (_url,{body,signal})=>{
        const request=JSON.parse(body);
        if (paid.length===1) return Response.json({status:'completed',output:discovered(old)});
        if (paid.length===2) {
          if (stage==='search') return failOnTimeout(signal);
          return Response.json({status:'completed',output:discovered(followup)});
        }
        assert.equal(signal.aborted,false);
        assert.equal(request.tools,undefined);
        const {sources}=JSON.parse(request.input[0].content);
        assert.equal(sources[0].passages[0].text,old.excerpt);
        return Response.json({status:'completed',output:generated({kind:'reported_context',
          statement:'The agency reported a closure near Central Station.',support:[pubSupport]})});
      },
      readPages:async (leads,{signal})=>{
        if (leads[0].url===old.url) { elapsed=22000; return [old]; }
        return failOnTimeout(signal);
      }}});
    assert.deepEqual(durations,[55000,15000]);
    assert.deepEqual(paid.map(item=>item.web),[true,true,false]);
    assert.equal(received.length,stage==='search'?2:3);
    assert.equal(answer.researchStatus,'context');
    assert.equal(answer.sources[0].url,old.url);
    assert.match(answer.answer,/closure near Central Station/);
  });
}

test('does not start another paid search when less than twelve seconds remain before synthesis reserve',async t=>{
  const dated={...report,publishedAt:'2026-11-06'};
  let elapsed=0;
  t.mock.method(Date,'now',()=>1_900_000_000_000+elapsed);
  const {answer,calls}=await run({outputs:[discovered(dated),generated({kind:'reported_context',
    statement:'The transit agency reported a closure.',support:[pubSupport]})],overrides:{
    readPages:async()=>{elapsed=30000;return [dated];}}});
  assert.equal(calls.length,2);
  assert.equal(calls[1].tools,undefined);
  assert.match(answer.answer,/agency reported a closure/);
});

test('an unfinished final model call still returns a cited passage and publisher receipt',async()=>{
  let calls=0;
  const {answer}=await run({outputs:[],overrides:{
    fetchImpl:async()=>{
      if (++calls===1) return Response.json({status:'completed',output:discovered(report)});
      return Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]});
    }}});
  assert.equal(calls,2);
  assert.equal(answer.researchStatus,'context');
  assert.match(answer.answer,/SkyTrain service around Central Station closed December 7 for repairs/);
  assert.equal(answer.answer,report.excerpt+' [1]');
  assert.deepEqual(answer.sources,[{title:report.title,url:report.url}]);
  assert.deepEqual(answer.researchContext.articles,[report]);
});

test('a New York story can explain attention in Toronto without a single regional post',async()=>{
  const postRegion={kind:'city',id:'x-toronto',name:'Toronto',country:'CA'};
  const empty={...sample,postRegion,posts:[],observation:{...sample.observation,title:'Subway',locationId:'x-toronto'}};
  const article={...report,url:'https://transit.example/new-york',title:'City transit service update',
    excerpt:'Power failures closed two New York subway lines during the evening commute.'};
  const story={title:'X News · Subway closures in New York',url:'https://x.com/i/trending/12345',
    excerpt:'Power failures in New York halted subway trains during the evening commute.',updatedAt:'2026-12-07T23:40:00Z'};
  const stages=[];
  const {answer,calls}=await run({postSample:empty,pages:[article],outputs:[discovered(article),generated(
    {kind:'likely_trigger',statement:'The New York subway closures may explain the attention.',support:[
      {sourceId:1,passageId:1},{sourceId:2,passageId:1}]})],overrides:{
    searchXNews:async args=>{stages.push('news'); assert.equal(args.topic,'Subway'); assert.equal(args.observedAt,observedAt);
      return {status:'matched',stories:[story,{...story,title:'Later outcome',updatedAt:'2026-12-08T02:00:00Z'}]};},
    loadRegionalPosts:async()=>{stages.push('posts');return {...empty,fetchedAt:observedAt};}
  }});
  assert.deepEqual(stages,['news','posts']);
  const discovery=JSON.parse(calls[0].input[0].content), synthesis=JSON.parse(calls.at(-1).input[0].content);
  assert.equal(discovery.audience,'Toronto');
  assert.equal(discovery.independentQuery,'Subway December 7, 2026');
  assert.deepEqual(discovery.xNewsStories.map(s=>s.title),[story.title]);
  assert.deepEqual(synthesis.sources.map(s=>s.type),['publisher','x_news']);
  assert.deepEqual(answer.sources.map(s=>s.url),[article.url,story.url]);
  assert.deepEqual(answer.xNewsLookup,{status:'matched',eligibleStories:1});
  assert.equal(answer.researchStatus,'explained');
  assert.doesNotMatch(answer.answer,/\bposts?\b/i);
});

test('worldwide legacy posts cannot substitute for regional evidence when X News is unavailable',async()=>{
  const {answer,calls}=await run({postSample:{...sample,searchScope:'public'},outputs:[discovered(report),generated(
    {kind:'reported_context',statement:'The agency reported a service closure.',support:[pubSupport]},cause)],
    overrides:{searchXNews:async()=>({status:'unavailable',stories:[],httpStatus:403})}});
  assert.deepEqual(JSON.parse(calls[0].input[0].content).postClues,[]);
  assert.deepEqual(answer.xNewsLookup,{status:'unavailable',eligibleStories:0,httpStatus:403});
  assert.equal(answer.researchStatus,'context');
  assert.deepEqual(answer.sources.map(s=>s.url),[report.url]);
});

const modi={...sample,observation:{...sample.observation,title:'Modi'},posts:[
  {...sample.posts[0],text:'His planned visit to Canada includes talks about the trade agreement.'}
]};
const rally={...report,title:'Modi to attend farm rally in Punjab',excerpt:'Narendra Modi is scheduled to address a farm rally in Moga on December 8.'};
const rallyStory={title:'X News · Modi speech in Moga',url:'https://x.com/i/trending/555',
  excerpt:'Narendra Modi will address a farm rally in Moga on December 8.',updatedAt:'2026-12-07T23:45:00Z'};
const visit={...followup,title:'Modi visit to Canada',excerpt:'His planned visit to Canada includes talks on the trade agreement.'};
const lookupRally=async()=>({status:'matched',stories:[rallyStory]});

test('an independent news index can supply a publisher dispatch when the model search finds no usable page',async()=>{
  const story={...rallyStory,title:'X News · SkyTrain service disruption',excerpt:'SkyTrain service closed for repairs around Central Station.'};
  const indexed={url:report.url,title:report.title,publishedAt:'2026-12-07T11:00:00Z'};
  const {answer,opened}=await run({outputs:[discovered(),generated(reported)],pages:[report],overrides:{
    searchXNews:async()=>({status:'matched',stories:[story]}),
    searchNewsLeads:async({topic,observedAt:cutoff})=>{assert.equal(topic,'SkyTrain');assert.equal(cutoff,observedAt);return [indexed];}
  }});
  assert.deepEqual(opened.flat().map(page=>page.url),[report.url]);
  assert.deepEqual(answer.sources,[{url:report.url,title:report.title}]);
  assert.match(answer.answer,/SkyTrain service around Central Station closed/);
});

test('news citations cannot support claims about regional posts, including clauses joined to a real news event',async()=>{
  const mixed='Narendra Modi’s scheduled December 8 rally may be prompting attention, though the supplied Canadian posts also point to his planned visit to Canada.';
  const {answer,calls}=await run({postSample:{...modi,posts:[]},outputs:[discovered(rally),discovered(visit),generated(
    {kind:'likely_trigger',statement:mixed,support:[{sourceId:1,passageId:1},{sourceId:3,passageId:1}]},
    {kind:'reported_context',statement:'Canadian posts describe a new election result.',support:[{sourceId:1,passageId:1}]})],
    pages:[rally,visit],overrides:{searchXNews:lookupRally,loadRegionalPosts:async()=>modi}});
  assert.match(JSON.parse(calls[1].input[0].content).localAlternatives[0],/visit to Canada/);
  assert.equal(answer.researchStatus,'context');
  assert.match(answer.answer,/farm rally in Moga/);
  assert.deepEqual(answer.sources.map(source=>source.url),[rally.url]);
  assert.doesNotMatch(answer.answer,/may be prompting|\bposts?\b|election result/);
});

test('an alternative story found from a regional clue can lead with a publisher citation when X News covers a competing event',async()=>{
  const {answer,calls}=await run({postSample:modi,pages:[rally,visit],outputs:[discovered(rally),discovered(visit),generated(
    {kind:'reported_context',statement:visit.excerpt,support:[{sourceId:2,passageId:1}]},
    {kind:'likely_trigger',statement:'The planned visit may explain attention around the trade agreement.',support:[
      {sourceId:2,passageId:1},{sourceId:4,passageId:1}]},
    {kind:'likely_trigger',statement:'The farm rally in Moga may explain this trend.',support:[
      {sourceId:1,passageId:1},{sourceId:3,passageId:1}]})],
    overrides:{searchXNews:lookupRally}});
  assert.deepEqual(JSON.parse(calls[1].input[0].content).localAlternatives,[modi.posts[0].text]);
  assert.equal(answer.researchStatus,'context');
  assert.equal(answer.answer,visit.excerpt+' [1]');
  assert.deepEqual(answer.sources.map(source=>source.url),[visit.url]);
});
