import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AskServiceError, ASK_LIMITS, runAskAgent } from '../server/ask-agent.mjs';

const asOf = '2026-12-01T13:45:00Z';
const evidence = { title: 'Moon mission in Florida Google', topicId: 'moon', source: 'google', placeId: 'US-FL', time: asOf };
const queries = [{ kind: 'topic_history', topic:'moon', source:'both' }, { kind:'headlines', topic:'moon' }];
function plan(list = queries) {
  return [
    { type:'reasoning', id:'r1', encrypted_content:'opaque-planning-state', summary:[] },
    { type:'function_call', name:'read_radar', call_id:'call_1', arguments:JSON.stringify({ queries:list }) }
  ];
}
const message = (text, annotations=[]) => ({ type:'message', role:'assistant', content:[{type:'output_text',text,annotations}] });

test('reports actionable provider failures without including raw upstream text', async () => {
  for (const [status,code,expected] of [[401,'invalid_api_key',/API key/],[429,'insufficient_quota',/credit balance/],
    [429,'rate_limit_exceeded',/rate-limited/],[400,'invalid_request_error',/planning request/]]) {
    const run = runAskAgent({question:'What is trending?', context:{mode:'live'}, lookup:async()=>({}), apiKey:'test',
      fetchImpl:async()=>Response.json({error:{code,message:'private provider text'}},{status})});
    await assert.rejects(run, error => error instanceof AskServiceError && expected.test(error.message)
      && !error.message.includes('private provider text'));
  }
});
function setup({ outputs, mode='live', lookupResult, signal, question='Where did it show up?', context={}, priorResearch, readPages=async()=>[] }) {
  const calls = [], reads = [];
  const request = runAskAgent({
    question, context:{mode,topicId:'moon',asOf,...context},
    history:[{role:'user',content:'Where did moon mission appear?'},{role:'assistant',content:'The later observation is private.'}],
    apiKey:'unit-test-key', signal, readPages, priorResearch,
    lookup: async (query,opts) => {
      assert.ok(opts.signal instanceof AbortSignal);
      reads.push(query);
      return typeof lookupResult === 'function' ? lookupResult(query) :
        lookupResult || {kind:query.kind,rows:[{title:'Moon mission'}],sources:[evidence]};
    },
    fetchImpl:async (url, options) => {
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.equal(options.redirect,'error');
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.headers.Authorization,'Bearer unit-test-key');
      calls.push(JSON.parse(options.body));
      const output = outputs.shift();
      assert.ok(output && calls.length <= ASK_LIMITS.responses, 'Unexpected model request');
      return Response.json({status:'completed',output});
    }
  });
  return {request,calls,reads};
}

test('live plans saved reads before web research and renders scoped observations and web citations inline', async () => {
  const citation = '[Airport notice](https://example.net/notice)';
  const answer = 'Google first saw it at 8:30 a.m. [R1] The airport reported cancellations. ' + citation;
  const annotation = { type:'url_citation', title:'Airport notice', url:'https://example.net/notice', start_index:answer.indexOf(citation),end_index:answer.length };
  const {request,calls,reads} = setup({outputs:[plan(), [
    {type:'web_search_call',action:{type:'open_page',url:annotation.url}}, message(answer,[annotation])
  ]]});
  const result = await request;
  assert.deepEqual(result.sources, [evidence, {title:'Airport notice',url:annotation.url}]);
  assert.equal(result.answer, 'Google first saw it at 8:30 a.m. [1] The airport reported cancellations. [2]');
  assert.equal(result.mode, 'ai');
  assert.deepEqual(reads,queries);
  assert.deepEqual(calls[0].tools.map(t=>t.type), ['function']);
  assert.deepEqual(calls[1].tools.map(t=>t.type), ['web_search']);
  assert.ok(calls[1].input.every(i => !i.id && !i.call_id));
  assert.match(calls[1].input.at(-1).content,/\[R1\]/);
  assert.match(calls[0].input[0].content,/later observation/);
  assert.equal(calls.length,2);
  for (const call of calls) {
    assert.equal(call.model,'gpt-6-luna');
    assert.equal(call.max_output_tokens,2000);
    assert.equal(call.service_tier,'default');
    assert.equal(call.store,false);
  }
  assert.equal(calls[1].max_tool_calls,4);
});

test('Replay has no web tool or later assistant observations, while preserving earlier user topic for a follow-up', async () => {
  const {request,calls} = setup({mode:'replay',outputs:[plan(), [message('First seen in this feed at 8:30 a.m. [R1]', [
    {type:'url_citation',title:'Later article',url:'https://example.net/future'}
  ])]]});
  const result = await request;
  assert.deepEqual(result.sources,[evidence]);
  assert.equal(calls[1].tools,undefined);
  for (const body of calls) {
    assert.doesNotMatch(JSON.stringify(body),/later observation is private|web_search|example.net\/future/);
    assert.match(JSON.stringify(body),/Where did moon mission appear/);
    assert.match(JSON.stringify(body),/2026-12-01T13:45/);
  }
});

test('rejects excessive saved tool requests before they are executed', async () => {
  const {request,calls,reads} = setup({outputs:[plan(Array(ASK_LIMITS.lookups+1).fill(queries[0]))]});
  await assert.rejects(request,/lookup was invalid/);
  assert.equal(calls.length,1);
  assert.equal(reads.length,0);
});

test('an unsupported model answer cannot present fabricated sources', async () => {
  const {request} = setup({outputs:[plan(),[message('A fabricated cause [R99] [1]', [
    {type:'url_citation',url:'javascript:alert(1)',title:'Injected'}
  ])]]});
  assert.deepEqual(await request,{mode:'ai',partial:true,answer:'I couldn’t verify an answer from the available sources for this place and time.',sources:[]});
});

test('an aborted request does not spend a model call', async () => {
  const {request,calls} = setup({outputs:[],signal:AbortSignal.abort()});
  await assert.rejects(request);
  assert.equal(calls.length,0);
});

test('a search snippet alone cannot substantiate an external explanation', async () => {
  const url = 'https://example.net/news';
  const {request} = setup({outputs:[plan(), [
    {type:'web_search_call',action:{type:'search',sources:[{type:'url',url}]}},
    message('A cause asserted from just a snippet.',[{type:'url_citation', title:'Reported cause',url}])
  ]]});
  const result = await request;
  assert.deepEqual(result.sources,[]);
  assert.match(result.answer,/couldn’t verify/);
});

test('a mixed web answer keeps separately cited facts and removes the unsupported explanation', async () => {
  const good = 'https://example.net/event?story=10', bad='https://example.net/event?story=11';
  const read = '[Official report](' + good + '#story)', unread = '[Another report](' + bad + ')';
  const reply = 'Google recorded the topic. [R1] The event went ahead. ' + read + ' A secret meeting caused the searches. ' + unread;
  const annotations = [[read,good+'#story'],[unread,bad]].map(([span,url])=>({
    type:'url_citation', title:url, url, start_index:reply.indexOf(span),end_index:reply.indexOf(span)+span.length
  }));
  const {request} = setup({outputs:[plan(),[
    {type:'web_search_call',status:'completed',action:{type:'open_page',url:good+'&utm_source=openai'}},
    message(reply,annotations)
  ]]});
  const r = await request;
  assert.match(r.answer,/Google recorded the topic\. \[1\]/);
  assert.match(r.answer,/The event went ahead\. \[2\]/);
  assert.doesNotMatch(r.answer,/meeting|Another report/);
  assert.match(r.answer,/left out a claim/);
  assert.deepEqual(r.sources.map(s=>s.url),[undefined,good+'#story']);
});

test('one question from a live topic always includes that feed and can recover its rank from saved evidence', async () => {
  const q = {kind:'topic_history', topic:'hurleman', source:'google',place:'CA'};
  const row = {topicId:q.topic,title:'Max Hurleman',place:'Canada',source:'google',placeId:'CA',firstRank:1,firstSeenAt:asOf,
    googleRelatedAt:asOf,googleRelatedText:'Older report about special teams\nSecond item'};
  const src = {topicId:q.topic,title:'Max Hurleman · Canada Google',placeId:'CA',source:'google',time:asOf};
  const {request,reads} = setup({question:'Why is this trending?',context:{topicId:q.topic,placeId:'CA',source:'google'},
    lookupResult:query => query.kind === q.kind ? {kind:q.kind,rows:[row],sources:[src]} : {kind:query.kind,rows:[],sources:[]},
    outputs:[[message('A search result suggests a secret meeting.',[
      {type:'url_citation',url:'https://elsewhere.example',title:'Unopened article'}
    ])], [message('No verified report.')]]});
  const r = await request;
  assert.deepEqual(reads[0],q);
  assert.equal(r.sources.length,2);
  assert.deepEqual(r.sources[0],src);
  assert.equal(r.sources[1].time,asOf);
  assert.match(r.answer,/Max Hurleman.*first seen.*Canada Google.*ranked #1.*\[1\]/);
  assert.match(r.answer,/couldn’t verify/);
  assert.match(r.answer,/Google included “Older report about special teams” as related coverage/);
  assert.doesNotMatch(r.answer,/meeting|Second item/);
});

test('an observation cited alongside an unread page cannot validate a mixed claim', async () => {
  const span='[Page](https://example.net/unread)';
  const reply='His retirement caused the surge. [R1] '+span;
  const {request} = setup({outputs:[plan(),[message(reply,[{type:'url_citation',title:'Unverified',
    url:'https://example.net/unread',start_index:reply.indexOf(span),end_index:reply.length}])]]});
  assert.doesNotMatch((await request).answer,/retirement/);
});

test('the Why button reuses consulted URLs for an explicit page read within the existing allowance', async () => {
  const url = 'https://publisher.example/local/event';
  const text = 'The event was announced that evening.';
  const observation = 'First seen in Florida. [R1] ';
  const citation = {type:'url_citation',url,title:'Local report',start_index:0,end_index:text.length};
  const search = {type:'web_search_call',action:{type:'search',sources:[{type:'url',url}]}};
  const row = {source:'google',place:'Florida',title:'Moon mission',firstSeenAt:asOf,firstRank:1};
  const {request,calls} = setup({question:'Why is this trending?',lookupResult:query=>query.kind==='topic_history'
    ? {kind:query.kind,rows:[row],sources:[evidence]} : {kind:query.kind,rows:[],sources:[]},
    outputs:[[search,message(text,[citation])],[{type:'web_search_call',action:{type:'open_page',url}},
      message(observation+text,[{...citation,start_index:observation.length,end_index:observation.length+text.length}])]]});
  const answer = await request;
  assert.equal(calls.length,2);
  assert.equal(calls[0].tools[0].type,'web_search');
  assert.deepEqual(calls[0].include,['web_search_call.action.sources']);
  assert.equal(calls[1].tool_choice,'required');
  assert.ok(1+calls[1].max_tool_calls <= ASK_LIMITS.webActions);
  assert.ok(calls[1].input.at(-1).content.includes(url));
  assert.ok(answer.sources.some(source=>source.url===url));
});

test('an incomplete topic explanation always has a complete feed observation, even around p.m. EST', async () => {
  const date = '2026-12-07T03:30:00.000Z';
  const row = {title:'Max Hurleman',topicId:'hurleman',source:'google',place:'Canada',placeId:'CA',firstSeenAt:date,firstRank:1};
  const src = {title:'Max Hurleman · Google · Canada',topicId:'hurleman',source:'google',placeId:'CA',time:date};
  const quote = '[article](https://example.net/unread)';
  const answer = 'Max Hurleman was first seen at 10:30 p.m. EST on December 6, ranked #1; the latest snapshot still lists him. [R1] ' +
    'A trade caused the searches. ' + quote;
  const {request} = setup({question:'Why is this trending?',context:{source:'google',placeId:'CA',topicId:'hurleman'},
    lookupResult:q => q.kind==='topic_history' ? {kind:q.kind,rows:[row],sources:[src]} : {kind:q.kind,rows:[],sources:[]},
    outputs:[plan(),[message(answer,[{type:'url_citation',url:'https://example.net/unread',
      start_index:answer.indexOf(quote),end_index:answer.length}])]]});
  const result = await request;
  assert.match(result.answer,/^“Max Hurleman” was first seen in the Canada Google feed at .*10:30.*ET, ranked #1\. \[1\]/);
  assert.doesNotMatch(result.answer,/EST on|trade caused|latest snapshot/);
  assert.deepEqual(result.sources,[src]);
});

test('a link that could not be opened is labelled as a search result, with no claim about its contents', async () => {
  const url = 'https://example.org/local-news';
  const row = {title:'Moon mission',place:'Florida',source:'google',firstRank:1,firstSeenAt:asOf};
  const web = {type:'web_search_call',action:{type:'search',sources:[{url,title:'Launch coverage'}]}};
  const turn = [web,message('A surprise landing caused a surge.',[{type:'url_citation',url,title:'Launch coverage'}])];
  const {request} = setup({question:'Why is this trending?',outputs:[turn,turn],lookupResult:q=>q.kind==='headlines'
    ? {kind:q.kind,rows:[],sources:[]} : {kind:q.kind,rows:[row],sources:[evidence]}});
  const answer = await request;
  assert.doesNotMatch(answer.answer,/surprise landing/);
  assert.match(answer.answer,/found a search result/i);
  assert.equal(answer.researchStatus,'inconclusive');
  assert.equal(answer.sources.at(-1).url,url);
  assert.match(answer.sources.at(-1).title,/Search result/);
});

test('verified lines stay intact when a local time contains abbreviations', async () => {
  const quote = '[article](https://example.net/unread)';
  const original = 'The Florida Google feed listed Moon mission at 7:30 p.m. EST on December 6.';
  const reply = original + ' [R1]\nA trade happened. ' + quote;
  const {request} = setup({outputs:[plan(),[message(reply,[{type:'url_citation',url:'https://example.net/unread',
    start_index:reply.indexOf(quote),end_index:reply.length}])]]});
  assert.ok((await request).answer.startsWith(original+' [1]'));
});

test('a late Canadian spike uses its local date, then explains the event using a page the server read', async () => {
  const url = 'https://www.cbc.ca/news/library-opening';
  const seen = '2026-12-07T03:30:00Z';
  const row = {title:'Library',topicId:'library',place:'Canada',placeId:'CA',source:'google',firstRank:1,
    firstSeenAt:seen,googleRelatedText:'An older interview about the library'};
  const search = {type:'web_search_call',status:'completed',action:{type:'search',sources:[{url}]}};
  const article = {url,title:'Library opens',publishedAt:'2026-12-07T02:00:00Z',excerpt:'The city opened its new library on Sunday.'};
  const {request,calls} = setup({question:'Why is this trending?',context:{topicId:'library',placeId:'CA',topicTitle:'Library'},
    lookupResult:q => q.kind==='topic_history' ? {kind:q.kind,rows:[row],sources:[{...evidence,topicId:'library'}]} :
      {kind:q.kind,rows:[],sources:[]},
    readPages:async (leads,opts) => {assert.deepEqual(leads,[{url,title:''}]);assert.ok(opts.signal);return [article];},
    outputs:[[search,message('Some results')],[message(JSON.stringify({claims:[{
      kind:'likely_trigger',statement:'The library opening likely drew attention that evening.',
      support:[{sourceId:1,quote:'The city opened its new library on Sunday.'}]}]}))]]});
  const answer = await request;
  assert.deepEqual(JSON.parse(calls[0].input[0].content),{topic:'Library',localDate:'December 6, 2026',audience:'Canada',platform:'google'});
  assert.doesNotMatch(JSON.stringify(calls[0].input),/older interview/);
  assert.equal(calls[0].max_tool_calls,2);
  assert.equal(calls[1].tools,undefined);
  assert.equal(calls[1].text.format.strict,true);
  assert.equal(JSON.parse(calls[1].input.at(-1).content).pages[0].excerpt,article.excerpt);
  assert.equal(answer.partial,undefined);
  assert.match(answer.answer,/ranked #1/);
  assert.match(answer.answer,/^The library opening likely drew attention that evening\. \[1\]/);
  assert.deepEqual(answer.sources[0],{title:article.title,url});
});

test('a named campaign uses its Canadian X snapshot and a translated, dated organizer passage', async () => {
  const tag = '#ExtendTS2023', seen = '2026-12-07T02:00:00Z';
  const url = 'https://organizer.ca/news/announcement';
  const excerpt = 'Resmi hashtag: #ExtendTS2023. Üyelerimizi destek için paylaşıma davet ediyoruz.';
  const article = {url,title:'Ekim ayında dijital etkinlik',publishedAt:'2026-10-19',excerpt};
  const row = {topicId:'ts',title:tag,place:'Canada',placeId:'CA',source:'x',runStartedAt:seen,
    firstSeenAt:seen,lastSeenAt:'2026-12-07T05:00:00Z',firstRank:1};
  const current = {...evidence,topicId:'ts',placeId:'CA',source:'x',time:seen};
  const {request,calls,reads} = setup({question:'Why is #ExtendTS2023 trending?',context:{source:'x',placeId:'CA'},
    lookupResult:q=>q.kind === 'topic_history' ? {kind:q.kind,rows:[row],sources:[current]} :
      {kind:q.kind,rows:q.kind==='place_trends'?[{title:'Petition 451-01325'}]:[],sources:[]},
    readPages:async()=>[article],
    outputs:[[{type:'web_search_call',action:{type:'search',sources:[{url}]}}],[],[message(JSON.stringify({claims:[{
      kind:'background', statement:'In October, the organizers asked supporters to post using #ExtendTS2023.',
      support:[{sourceId:1,quote:excerpt}]}]}))]]});
  const result = await request;
  assert.deepEqual(reads.map(q=>q.kind),['topic_history','headlines','place_trends']);
  assert.equal(reads[0].topic,tag);
  assert.equal(reads[2].to,seen);
  assert.equal(calls[1].tool_choice,'required');
  assert.equal(calls[2].tools,undefined);
  assert.deepEqual(JSON.parse(calls[0].input[0].content),{topic:tag,localDate:'December 6, 2026',
    audience:'Canada',platform:'x',otherTopicsInSameSnapshot:['Petition 451-01325']});
  assert.equal(result.researchStatus,'context');
  assert.match(result.answer,/^In October, the organizers/);
  assert.match(result.answer,/December 6, 2026/);
  assert.doesNotMatch(result.answer,/search result/i);
  assert.deepEqual(result.sources,[{url,title:article.title},current]);
});

test('a background page prompts a new date-specific search whose reporting is available for the final answer', async () => {
  const base = {url:'https://civic.org/about',title:'About our campaign',publishedAt:null,excerpt:'Residents have advocated for more frequent buses for years.'};
  const update = {url:'https://civic.org/news/december-vote',title:'Council vote announced',publishedAt:asOf,
    excerpt:'On Tuesday council votes on the residents’ request to extend evening bus service.'};
  const search = page=>[{type:'web_search_call',action:{type:'search',sources:[page]}}];
  const {request,calls} = setup({question:'Why is this trending?',readPages:async hits=>
    hits.map(hit=>hit.url===base.url ? base : update),
    outputs:[search(base),search(update),[message(JSON.stringify({claims:[{kind:'likely_trigger',
      statement:'The upcoming council vote likely renewed interest in evening bus service.',
      support:[{sourceId:2,quote:update.excerpt}]}]}))]]});
  const result = await request;
  assert.equal(calls[0].max_tool_calls + calls[1].max_tool_calls,4);
  assert.equal(JSON.parse(calls[1].input[0].content).backgroundAlreadyRead[0].site,'civic.org');
  assert.equal(JSON.parse(calls[2].input[0].content).pages.length,2);
  assert.match(result.answer,/^The upcoming council vote/);
  assert.equal(result.sources[0].url,update.url);
});

test('an October schedule cannot answer the campaign-purpose follow-up; the new search uses the actual question', async () => {
  const question = 'What is the campaign about';
  const topic = '#ExtendTS2023';
  const schedule = {title:'October announcement',url:'https://example.org/oct',publishedAt:'2026-10-19',
    excerpt:'The organizer asked supporters to post from eight to ten for three nights in October.'};
  const purpose = {title:'About our petition',url:'https://example.org/petition',publishedAt:null,
    excerpt:'The petition asks Canada to extend open work permits for residents affected by the earthquakes.'};
  const found = [{type:'web_search_call',action:{type:'search',sources:[{url:purpose.url,title:purpose.title}]}}];
  const claim = {kind:'answer',statement:'The campaign wants Canada to extend work permits for earthquake-affected residents.',
    support:[{sourceId:1,quote:purpose.excerpt}]};
  const {request,calls,reads} = setup({question,context:{topicTitle:topic},priorResearch:{topic,articles:[schedule]},
    readPages:async()=>[purpose],outputs:[[message('{"claims":[]}')],found,[message(JSON.stringify({claims:[claim]}))]]});
  const answer = await request;
  assert.equal(calls.length,3);
  assert.equal(JSON.parse(calls[1].input[0].content).question,question);
  assert.deepEqual(reads,[]);
  assert.deepEqual(answer.sources,[{url:purpose.url,title:purpose.title}]);
  assert.equal(answer.answer,claim.statement+' [1]');
});

test('a purpose question from an older client researches the selected topic without relying on a receipt', async () => {
  const {request,calls,reads} = setup({question:'What is the campaign about?',context:{topicTitle:'#Campaign'},
    outputs:[[message('No search hits')]]});
  const answer = await request;
  assert.equal(calls[0].tools[0].type,'web_search');
  assert.equal(JSON.parse(calls[0].input[0].content).selectedTopic,'#Campaign');
  assert.deepEqual(reads,[]);
  assert.equal(answer.researchStatus,'inconclusive');
  assert.doesNotMatch(answer.answer,/rank|first seen/i);
  assert.deepEqual(answer.sources,[]);
});
