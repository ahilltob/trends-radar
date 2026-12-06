import { createHash } from 'node:crypto';
import { createSupabaseStore } from './supabase.mjs';
import {
  reviewMessages, reviewSchema, translationMessages, translationSchema
} from '../supabase/functions/radar-match/review.mjs';

const gateway = 'https://ai-gateway.vercel.sh/v1';
const model = 'nvidia/nemotron-3.5-lightning-free';
const maxBodyBytes = 128 * 1024;
const pairKeys = ['headline', 'summary', 'topicTitle', 'topicContext'];

function fail(status, message) {
  return Object.assign(new Error(message), { httpStatus: status });
}

async function readBody(req) {
  if (Number(req.headers['content-length']) > maxBodyBytes) throw fail(413, 'Batch too large.');
  // text/plain preserves the exact bytes signed by the collector, including spaces.
  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
    if (Buffer.byteLength(req.body) > maxBodyBytes) throw fail(413, 'Batch too large.');
    return Buffer.from(req.body);
  }
  if (req.body != null || !req[Symbol.asyncIterator]) throw fail(400, 'Expected a text body.');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > maxBodyBytes) throw fail(413, 'Batch too large.');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function operation(raw) {
  let job;
  try { job = JSON.parse(raw.toString('utf8')); } catch { throw fail(400, 'Invalid batch.'); }
  const batchSize = list => Array.isArray(list) && list.length >= 1 && list.length <= 8;
  if (job && Object.keys(job).length === 2) {
    if (job.purpose === 'review' && batchSize(job.pairs) && job.pairs.every(pair =>
      pair && Object.keys(pair).length === pairKeys.length && pairKeys.every(key =>
        typeof pair[key] === 'string' && pair[key].length <= 4096) && pair.headline.trim() && pair.topicTitle.trim())) {
      return { name:'headline_decisions', messages:reviewMessages(job.pairs), schema:reviewSchema };
    }
    if (job.purpose === 'translate' && batchSize(job.texts) && job.texts.every(text =>
      typeof text === 'string' && text.trim() && text.length <= 2800)) {
      return { name:'retrieval_translations', messages:translationMessages(job.texts), schema:translationSchema };
    }
  }
  throw fail(400, 'Invalid matching operation.');
}

async function checkGrant(env, fetchImpl, token, body) {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN } = env;
  const reader = createSupabaseStore({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN }, fetchImpl);
  const digest = createHash('sha256').update(body).digest('hex');
  const grant = await reader.request('rpc/consume_trends_radar_model_grant', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({ p_token:token, p_digest:digest })
  });
  return (await grant.json()) === true;
}

// Callers and team routing rules must not silently switch to a paid provider.
async function callModel(task, credential, fetchImpl) {
  const catalog = await fetchImpl(gateway + '/models', {redirect:'error', signal:AbortSignal.timeout(8000)});
  if (!catalog.ok) throw fail(503, 'The model catalog is unavailable.');
  const listing = await catalog.json();
  const price = listing.data?.find(entry => entry.id === model)?.pricing;
  const isZero = value => value === 0 || typeof value === 'string' && /^0(?:\.0+)?$/.test(value);
  if (!price || !isZero(price.input) || !isZero(price.output) || !Object.values(price).every(isZero)) {
    throw fail(503, 'The matching model is unavailable at zero cost.');
  }
  const result = await fetchImpl(gateway + '/chat/completions', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(45_000),
    headers:{'Content-Type':'application/json', Authorization:'Bearer ' + credential},
    body:JSON.stringify({
      model, messages:task.messages, providerOptions:{gateway:{only:['nvidia']}},
      temperature:0, reasoning_effort:'none', max_tokens:6000,
      response_format:{type:'json_schema', json_schema:{name:task.name, strict:true, schema:task.schema}}
    })
  });
  if (!result.ok) {
    if (result.status === 403) {
      const rejected = await result.json().catch(() => null);
      const detail = rejected?.error;
      const type = String(detail?.type || detail?.code || '');
      if (type === 'customer_verification_required' || /valid (?:credit card|payment method)|add a (?:card|payment method)/i.test(String(detail?.message || ''))) {
        throw fail(503, 'Vercel AI Gateway requires account verification before using its free model.');
      }
      if (/free tier|paid tier|purchase .*credits/i.test(String(detail?.message || ''))) {
        throw fail(503, 'Vercel AI Gateway has not enabled this model for the team’s free tier.');
      }
    } else {
      await result.body?.cancel();
    }
    throw fail(result.status === 429 ? 429 : 503, 'The matching model returned HTTP ' + result.status + '.');
  }
  const completion = await result.json();
  const choice = completion.choices?.[0];
  if (choice?.finish_reason !== 'stop' || choice.message?.refusal || typeof choice.message?.content !== 'string' || !choice.message.content.trim()) {
    throw fail(502, 'The matching model returned an incomplete decision.');
  }
  // Only return the text needed for evidence validation, never provider traces.
  return {choices:[{finish_reason:'stop', message:{role:'assistant', content:choice.message.content}}]};
}

export async function sendMatchModel(request, response, {env = process.env, fetchImpl = fetch} = {}) {
  const send = (status, data) => {
    response.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
    response.end(JSON.stringify(data));
  };
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return send(405, {error:'Use POST.'});
  }
  try {
    const token = request.headers['x-radar-model-grant'];
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw fail(403, 'A valid worker grant is required.');
    if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'text/plain') {
      throw fail(415, 'Use a UTF-8 text body.');
    }
    const raw = await readBody(request);
    const task = operation(raw);
    if (!(await checkGrant(env, fetchImpl, token, raw))) throw fail(403, 'The worker grant is invalid or expired.');
    const credential = (env.VERCEL === '1' && request.headers['x-vercel-oidc-token']) || env.VERCEL_OIDC_TOKEN;
    if (!credential) throw fail(503, 'The deployment model identity is unavailable.');
    return send(200, await callModel(task, credential, fetchImpl));
  } catch (error) {
    return send(error.httpStatus || 503, {error:error.httpStatus ? error.message : 'The matching service is temporarily unavailable.'});
  }
}
