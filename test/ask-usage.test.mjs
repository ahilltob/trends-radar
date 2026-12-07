import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAskAgent } from '../server/ask-agent.mjs';
import { createAskUsage } from '../server/ask-usage.mjs';

function modelResponse(overrides = {}) {
  return {
    id:'resp_1', model:'gpt-6-luna', service_tier:'default', status:'completed', output:[],
    usage:{input_tokens:2000, output_tokens:100, input_tokens_details:{cached_tokens:400, cache_write_tokens:600}},
    tool_usage:{web_search:{num_requests:1}}, ...overrides
  };
}
const question = {
  question:'Why is this trending?', context:{mode:'live',topicId:'moon'}, apiKey:'test',
  lookup:async query => ({kind:query.kind,rows:[],sources:[]}), readPages:async () => []
};

test('meters both research steps and counts billable searches independently of page opens', async () => {
  const usage = createAskUsage();
  const responses = [
    modelResponse({output:[{type:'web_search_call',action:{type:'open_page', url:'https://example.org/article'}}]}),
    modelResponse({id:'resp_2', tool_usage:{web_search:{num_requests:0}}})
  ];
  const clientIds = [];
  await runAskAgent({...question, usage, fetchImpl:async (url, options) => {
    clientIds.push(options.headers['X-Client-Request-Id']);
    return Response.json(responses.shift(), {headers:{'x-request-id':'req_123'}});
  }});
  const {costMicros,calls} = usage.result();
  // 1000 ordinary + 400 cached + 600 written + 100 output = 229 microdollars per response.
  assert.equal(costMicros, 10_458);
  assert.deepEqual(calls.map(call => call.searches), [1,0]);
  assert.deepEqual(calls.map(call => call.stage), ['source search','source check']);
  assert.deepEqual(calls.map(call => call.clientRequestId), clientIds);
  assert.equal(new Set(clientIds).size, 2);
  assert.equal(calls[1].requestId, 'req_123');
  assert.equal(calls[1].responseId, 'resp_2');
});

test('an incomplete model response with usage is metered before falling back', async () => {
  const usage = createAskUsage();
  const response = modelResponse({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}});
  await assert.rejects(runAskAgent({...question, usage, fetchImpl:async () => Response.json(response)}),
    /response length limit/);
  assert.equal(usage.result().costMicros, 10_229);
});

test('missing web or token evidence, tier mismatch and a lost response retain the hold', async () => {
  for (const fields of [{tool_usage:null}, {usage:null}, {service_tier:'priority'}, {model:'another-model'},
    {usage:{input_tokens:10,output_tokens:20,input_tokens_details:{cached_tokens:20,cache_write_tokens:0}}}]) {
    const usage = createAskUsage();
    const receipt = usage.start('answer', true);
    receipt.received(new Response(), modelResponse(fields));
    assert.equal(usage.result().costMicros, null);
  }
  const usage = createAskUsage();
  let i = 0;
  await runAskAgent({...question, usage, fetchImpl:async () => {
    if (++i === 2) throw new Error('response lost');
    return Response.json(modelResponse());
  }});
  assert.equal(usage.result().costMicros, null);
  assert.equal(usage.result().calls[0].costMicros, 10_229);
  assert.ok(usage.result().calls[1].clientRequestId);
});

test('no provider dispatch or an explicit credential rejection costs zero', async () => {
  const usage = createAskUsage();
  await assert.rejects(runAskAgent({...question, usage, lookup:async () => { throw new Error('offline'); }}));
  assert.deepEqual(usage.result(), {costMicros:0,calls:[]});
  const rejected = Response.json({error:{code:'invalid_api_key'}}, {status:401});
  await assert.rejects(runAskAgent({...question, usage, fetchImpl:async () => rejected}));
  assert.equal(usage.result().costMicros, 0);
  assert.equal(usage.result().calls.length, 1);
});

test('long context and cache lifetimes use their own rates, rounded up to a microdollar', () => {
  const usage = createAskUsage();
  const receipt = usage.start('planning',false);
  receipt.received(new Response(), modelResponse({tool_usage:null, usage:{
    input_tokens:300001,output_tokens:1,input_tokens_details:{cached_tokens:100000,cache_write_tokens:200000,
      cache_write_tokens_details:{ttl_30m_tokens:100000,ttl_12h_tokens:100000}}}}));
  // (1 * 200 + 100k * 20 + 100k * 250 + 100k * 500 + 1 * 750) nanodollars.
  assert.equal(usage.result().costMicros, 77_001);
});
