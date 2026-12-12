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
  assert.match(why.result.notice,/AI analysis was skipped/);
  assert.doesNotMatch(why.result.notice,/live research/i);
  const settled = [];
  const failed = await ask(body, {reserve:async()=>({reserved:true,attempt:'a'}), settle:async args=>settled.push(args),
    run:async()=>{throw new Error('vendor');}});
  assert.equal(settled[0].attempt,'a');
  assert.deepEqual(settled[0].usage, {costMicros:0,calls:[]});
  assert.equal(failed.result.mode,'saved');
  assert.match(failed.result.notice,/service/);
});

test('a successful answer settles its own request before the response is sent', async () => {
  const result = {mode:'agent',answer:'A saved finding',sources:[]};
  const response = await ask({question:'What was trending?',context}, {
    reserve:async()=>({reserved:true,attempt:'owner'}),
    run:async({usage})=>{
      const receipt = usage.start('answer',false);
      receipt.received(new Response(),{status:'completed',model:'gpt-6-luna',service_tier:'default',
        usage:{input_tokens:1000,output_tokens:200,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}}});
      return result;
    },
    settle:async({attempt,usage})=>{assert.equal(attempt,'owner'); assert.equal(usage.costMicros,200);}
  });
  assert.deepEqual(response.result,result);
});

test('a blocked live Why question gives the saved rank, time and source and explains the skipped research', async () => {
  const liveStore = new RadarStore();
  const seen = new Date(Date.now() - 60_000).toISOString();
  liveStore.apply({type:'feed', locationId:'CA', source:'google', time:seen, rows:[{title:'mason rudolph'}]});
  const topic = [...liveStore.topics.values()][0];
  const body = {question:'Why is this trending?', context:{mode:'live', source:'google', placeId:'CA',
    topicId:topic.id, topicTitle:topic.title}};
  const response = await ask(body, {store:liveStore, reserve:async()=>({reserved:false,reason:'limit'}),
    run:()=>assert.fail('a declined reservation started research')});
  assert.equal(response.status,200);
  assert.equal(response.result.mode,'saved');
  assert.equal(response.result.partial,true);
  assert.deepEqual(response.result.sources.map(row=>[row.placeId,row.time]),[['CA',seen]]);
  assert.match(response.result.answer,/Canada first listed “mason rudolph”.*ET \(rank #1\)\. \[1\]/);
  assert.match(response.result.answer,/no matching saved headline/);
  assert.doesNotMatch(response.result.answer,/These records show timing/);
  assert.match(response.result.notice,/Live research was skipped because the remaining monthly AI allowance/);
});

test('demo archive mode clamps live Ask lookups to the archive end timestamp', async () => {
  const archiveStore = new RadarStore();
  archiveStore.apply({type:'feed', locationId:'CA', source:'google', time:'2026-12-11T12:00:00.000Z',
    rows:[{title:'First'},{title:'Second'},{title:'Climber'}]});
  archiveStore.apply({type:'feed', locationId:'CA', source:'google', time:'2026-12-12T07:55:00.000Z',
    rows:[{title:'Climber'},{title:'First'},{title:'Second'}]});
  const body = {question:'What is rising in Canada?', context:{mode:'live', source:'google', placeId:'CA'}};
  const response = await ask(body, {
    store: archiveStore,
    env: { RADAR_DEMO_ARCHIVE: 'true', RADAR_DEMO_ARCHIVE_END: '2026-12-12T07:55:01.894Z' },
    reserve: async () => ({reserved:false, reason:'disabled'})
  });
  assert.equal(response.status, 200);
  assert.match(response.result.answer, /Climber/);
  assert.ok(response.result.sources.some(source => source.title.includes('Climber')));
});
