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
function setup({ outputs, mode='live', lookupResult, signal }) {
  const calls = [], reads = [];
  const request = runAskAgent({
    question:'Where did it show up?', context:{mode,topicId:'moon',asOf},
    history:[{role:'user',content:'Where did moon mission appear?'},{role:'assistant',content:'The later observation is private.'}],
    apiKey:'unit-test-key', signal,
    lookup: async (query,opts) => {
      assert.ok(opts.signal instanceof AbortSignal);
      reads.push(query);
      return lookupResult || {kind:query.kind,rows:[{title:'Moon mission'}],sources:[evidence]};
    },
    fetchImpl:async (url, options) => {
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.equal(options.redirect,'error');
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.headers.Authorization,'Bearer unit-test-key');
      calls.push(JSON.parse(options.body));
      const output = outputs.shift();
      assert.ok(output, 'A third model request exceeded the budget');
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
  assert.deepEqual(calls[1].input.find(i=>i.type==='reasoning').encrypted_content,'opaque-planning-state');
  assert.match(calls[1].input.find(i=>i.type==='function_call_output').output,/\[R1\]/);
  assert.match(calls[0].input[0].content,/later observation/);
  assert.equal(calls.length,2);
  for (const call of calls) {
    assert.equal(call.model,'gpt-5-mini');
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
  assert.deepEqual(await request,{mode:'ai',answer:'I couldn’t verify an answer from the available sources for this place and time.',sources:[]});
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
  assert.match(result.answer,/couldn’t verify the contents/);
});
