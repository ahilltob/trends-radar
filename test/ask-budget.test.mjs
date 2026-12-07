import assert from 'node:assert/strict';
import test from 'node:test';
import { ASK_QUESTION_CENTS, askBudgetConfig, reserveAskBudget, settleAskBudget } from '../server/ask-budget.mjs';

const env = {ASK_AI_ENABLED:'true', OPENAI_API_KEY:'test-only', AI_MONTHLY_BUDGET_USD:'1.30', RADAR_READ_TOKEN:'a'.repeat(43)};
const stub = value => async () => Response.json(value);

test('Ask spend requires explicit opt-in, a key and a positive, cent-precise budget independent of X', async () => {
  assert.deepEqual(askBudgetConfig(env), {enabled:true, monthlyCents:130});
  for (const overrides of [
    {ASK_AI_ENABLED:'false', X_PAID_COLLECTION_ENABLED:'true'}, {OPENAI_API_KEY:' '},
    {AI_MONTHLY_BUDGET_USD:' '}, {AI_MONTHLY_BUDGET_USD:'-1'}, {AI_MONTHLY_BUDGET_USD:'0'},
    {AI_MONTHLY_BUDGET_USD:'0.999'}, {AI_MONTHLY_BUDGET_USD:'1e2'}, {AI_MONTHLY_BUDGET_USD:'21474836.48'}
  ]) {
    const result = await reserveAskBudget({env:{...env, ...overrides}, request:() => assert.fail('Unexpected budget request')});
    assert.deepEqual(result, {reserved:false, reason:'disabled'});
  }
});

test('only a positive durable reservation can authorize a provider request', async () => {
  let options;
  const request = async (url, init) => {
    assert.equal(url, 'rpc/reserve_trends_radar_ask');
    options = init;
    return Response.json('reserved');
  };
  const grant = await reserveAskBudget({env, request});
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['x-radar-read-token'], env.RADAR_READ_TOKEN);
  assert.equal(options.body.includes(env.OPENAI_API_KEY), false);
  const {p_attempt, p_monthly_cents, p_question_cents} = JSON.parse(options.body);
  assert.deepEqual(grant, {reserved:true, reason:'reserved', attempt:p_attempt});
  assert.match(p_attempt, /^[a-f0-9-]{36}$/);
  assert.equal(p_monthly_cents, 130);
  assert.equal(p_question_cents, ASK_QUESTION_CENTS);
  for (const result of ['duplicate', null, {state:'reserved'}]) {
    assert.deepEqual(await reserveAskBudget({env, request:stub(result)}), {reserved:false, reason:'unavailable'});
  }
  assert.deepEqual(await reserveAskBudget({env, request:stub('limit')}), {reserved:false, reason:'limit'});
  assert.deepEqual(await reserveAskBudget({env:{...env, AI_MONTHLY_BUDGET_USD:'0.01'}}), {reserved:false, reason:'limit'});
});

test('settlement retries with exactly the same receipt after a lost database response', async () => {
  const sent = [];
  const request = async (url, options) => {
    assert.equal(url, 'rpc/settle_trends_radar_ask');
    sent.push(JSON.parse(options.body));
    if (sent.length === 1) throw new Error('lost reply');
    return Response.json('settled');
  };
  const usage = {costMicros:19875, calls:[{responseId:'resp_test'}]};
  await settleAskBudget({env, request, attempt:'attempt', usage});
  assert.deepEqual(sent, Array(2).fill({p_attempt:'attempt', p_cost_micros:19875, p_receipt:{calls:usage.calls}}));
});

test('lost, unconfigured and unsuccessful budget requests fail closed', async () => {
  let calls = 0;
  const lost = async () => { calls++; throw new Error('Timeout'); };
  assert.equal((await reserveAskBudget({env, request:lost})).reason, 'unavailable');
  assert.equal(calls, 1);
  assert.equal((await reserveAskBudget({env})).reason, 'unavailable');
  assert.equal((await reserveAskBudget({env:{...env,RADAR_READ_TOKEN:''}, request:stub('reserved')})).reason, 'unavailable');
  assert.equal((await reserveAskBudget({env, request:async () => Response.json('reserved', {status:403})})).reason, 'unavailable');
});
