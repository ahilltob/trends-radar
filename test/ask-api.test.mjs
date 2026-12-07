import test from 'node:test';
import assert from 'node:assert/strict';
import { RadarStore } from '../server/store.mjs';
import { sendAsk } from '../server/ask-api.mjs';

const store = new RadarStore();
const time = hhmm => '2026-12-01T' + hhmm + ':00.000Z';
for (const [locationId,source,hhmm] of [['US-FL','google','13:30'], ['x-miami','x','14:00']]) {
  store.apply({type:'feed', locationId, source, time:time(hhmm), rows:[{title:'Moon mission'}]});
}
const context = {mode:'replay', asOf:time('13:45'), source:'both', country:'US', topicTitle:'Moon mission'};
test('the model availability check never generates an answer or spends the allowance', async t => {
  t.mock.method(globalThis,'fetch',async url => {
    assert.equal(url,'https://api.openai.com/v1/models');
    return Response.json({data:[{id:'gpt-6-luna'},{id:'account-private-model'}]});
  });
  const deps = {env:{ASK_AI_ENABLED:'true',AI_MONTHLY_BUDGET_USD:'1',OPENAI_API_KEY:'test'},
    reserve:()=>assert.fail(),run:()=>assert.fail()};
  const result = await ask(null, deps, {method:'GET',url:'/api/ask?check=model'});
  assert.deepEqual(result.result,{state:'available',model:'gpt-6-luna'});
});
async function ask(body, deps = {}, override = {}) {
  const response = {setHeader(){}, writeHead(status){this.status = status;}, end(value){this.result = JSON.parse(value);}};
  await sendAsk({method:'POST', headers:{'content-type':'application/json'}, body, ...override}, response,
    {store, env:{}, readNews:async () => ({headlines:[]}), ...deps});
  return response;
}

test('real Ask endpoint returns only replay evidence visible at the chosen time without an AI key', async () => {
  const before = await ask({question:'Where has Moon mission shown up?', context});
  assert.equal(before.status, 200);
  assert.equal(before.result.mode, 'saved');
  assert.deepEqual(before.result.sources.map(item=>item.placeId), ['US-FL']);
  const after = await ask({question:'Where has Moon mission shown up?', context:{...context,asOf:time('14:05')}});
  assert.deepEqual(after.result.sources.map(item=>item.placeId), ['US-FL','x-miami']);
  assert.match(after.result.answer, /Miami/);
});

test('Ask validates a request before consulting the meter or model', async () => {
  const reserve = () => assert.fail('invalid request reached meter');
  const body = {question:'What is trending?',context};
  assert.equal((await ask({...body, context:{...context,asOf:'later'}}, {reserve})).status,400);
  assert.equal((await ask({...body,question:'a'.repeat(1001)}, {reserve})).status,400);
  assert.equal((await ask(body,{reserve},{method:'GET'})).status,405);
  assert.equal((await ask(body,{reserve},{headers:{'content-type':'text/plain'}})).status,415);
});

test('budget refusal and model errors both leave saved lookups available', async () => {
  const body = {question:'Where has Moon mission shown up?', context};
  const saved = await ask({...body, savedOnly:true}, {reserve:()=>assert.fail('saved-only request touched the meter')});
  assert.equal(saved.result.mode,'saved');
  const underLimit = await ask(body, {reserve:async()=>({reserved:false,reason:'limit'}),run:()=>assert.fail()});
  assert.equal(underLimit.result.mode,'saved');
  assert.match(underLimit.result.notice,/allowance/);
  assert.equal(underLimit.result.partial,undefined);
  const why = await ask({...body,question:'Why is Moon mission trending?'}, {
    reserve:async()=>({reserved:false,reason:'limit'}),run:()=>assert.fail()
  });
  assert.equal(why.result.partial,true);
  assert.ok(why.result.sources.length);
  const failed = await ask(body, {reserve:async()=>({reserved:true}),run:async()=>{throw new Error('vendor');}});
  assert.equal(failed.result.mode,'saved');
  assert.match(failed.result.notice,/service/);
});
