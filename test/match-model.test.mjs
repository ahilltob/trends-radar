import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';
import { sendMatchModel } from '../server/match-model.mjs';
import { readCompletion } from '../supabase/functions/radar-match/review.mjs';

const token = 'a'.repeat(64);
const model = 'nvidia/nemotron-3.5-lightning-free';
const env = {
  VERCEL_OIDC_TOKEN:'deployment-identity', SUPABASE_URL:'https://project.example',
  SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test', RADAR_READ_TOKEN:'r'.repeat(43)
};
const pair = {headline:'Workers walk off the job', summary:'Canada Post workers began a strike.',
  topicTitle:'Canada Post strike', topicContext:''};

function setup(job = {purpose:'review', pairs:[pair]}, options = {}) {
  // Unicode and whitespace verify that tampering cannot survive reserialization.
  const raw = JSON.stringify(job, null, 1) + '\n';
  const expected = createHash('sha256').update(raw).digest('hex');
  const requests = [];
  let used = false;
  async function fetchImpl(url, init) {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === '/rest/v1/rpc/consume_trends_radar_model_grant') {
      assert.equal(init.headers['x-radar-read-token'], env.RADAR_READ_TOKEN);
      const grant = JSON.parse(init.body);
      const valid = grant.p_digest === expected && grant.p_token === token && !used;
      if (valid) used = true;
      return Response.json(valid);
    }
    if (path === '/v1/models') return Response.json({data:[{id:model, pricing:options.price || {input:'0',output:'0'}}]});
    assert.equal(path, '/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer deployment-identity');
    const chat = JSON.parse(init.body);
    assert.equal(chat.model, model);
    assert.deepEqual(chat.providerOptions, {gateway:{only:['nvidia']}});
    assert.equal(chat.response_format.type, 'json_schema');
    assert.equal(chat.response_format.json_schema.strict, true);
    assert.equal(chat.messages[0].role, 'system');
    assert.equal(chat.messages[1].role, 'user');
    if (options.status) return Response.json(options.error || 'private provider details', {status:options.status});
    return Response.json({sensitiveTrace:'private', choices:[{finish_reason:'stop', message:{content:'{"decisions":[]}',reasoning:'private'}}]});
  }
  async function invoke({body = raw, method = 'POST', headers = {}, asStream = false} = {}) {
    const request = asStream ? Readable.from([Buffer.from(body)]) : {body};
    Object.assign(request, {method, headers:{'content-type':'text/plain; charset=utf-8', 'x-radar-model-grant':token, ...headers}});
    const res = {setHeader(){}, writeHead(status){this.status = status;}, end(text){this.data = JSON.parse(text);}};
    await sendMatchModel(request, res, {env, fetchImpl});
    return res;
  }
  return {invoke, requests, raw};
}

test('the hosted reviewer accepts only a single claim on the exact worker bytes', async () => {
  const app = setup();
  assert.equal((await app.invoke({body:app.raw.trim()})).status, 403);
  const out = await app.invoke({asStream:true});
  assert.equal(out.status, 200);
  assert.deepEqual(readCompletion(out.data), {decisions:[]});
  assert.doesNotMatch(JSON.stringify(out.data), /private/);
  assert.equal((await app.invoke()).status, 403);
  assert.equal(app.requests.filter(path => path.endsWith('/completions')).length, 1);
});

test('the gateway rejects arbitrary prompts, large batches and anonymous requests', async () => {
  const app = setup();
  assert.equal((await app.invoke({method:'GET'})).status, 405);
  assert.equal((await app.invoke({headers:{'x-radar-model-grant':''}})).status, 403);
  assert.equal((await app.invoke({headers:{'content-type':'application/json'}})).status, 415);
  assert.equal((await app.invoke({body:' '.repeat(132000)})).status, 413);
  assert.equal((await app.invoke({body:JSON.stringify({purpose:'review', pairs:[pair], messages:[]})})).status, 400);
  assert.equal((await app.invoke({body:JSON.stringify({purpose:'chat', texts:['Hello']})})).status, 400);
  assert.equal((await app.invoke({body:JSON.stringify({purpose:'translate', texts:Array(9).fill('Bonjour')})})).status, 400);
  assert.deepEqual(app.requests, []);
});

test('the signed translation uses the same fixed free provider', async () => {
  const app = setup({purpose:'translate', texts:['Grève des postes à Montréal']});
  assert.equal((await app.invoke()).status, 200);
  assert.ok(app.requests.includes('/v1/chat/completions'));
});

test('missing, partial, or nonzero catalog rates stop the model request', async () => {
  for (const price of [{}, {input:'0'}, {input:'0',output:'0.02'}, {input:null,output:'0'}, {input:'0',output:'0',input_cache_read:'0.01'}]) {
    const app = setup(undefined, {price});
    assert.equal((await app.invoke()).status, 503);
    assert.equal(app.requests.includes('/v1/chat/completions'), false);
  }
});

test('a rate limit reaches the worker without leaking the provider response or retrying', async () => {
  const app = setup(undefined, {status:429});
  const out = await app.invoke();
  assert.equal(out.status, 429);
  assert.doesNotMatch(out.data.error, /private/);
  assert.equal(app.requests.filter(path => path.endsWith('/completions')).length, 1);
});

test('a Vercel account verification gate has a clear diagnosis and never exposes provider details', async () => {
  const app = setup(undefined, {status:403, error:{error:{type:'customer_verification_required',message:'private diagnostic'}}});
  const result = await app.invoke();
  assert.equal(result.status, 503);
  assert.match(result.data.error, /requires account verification/);
  assert.doesNotMatch(result.data.error, /private/);
});
