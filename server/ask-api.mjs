import { createAskRecords } from './ask-records.mjs';
import { ASK_MODEL, AskServiceError, runAskAgent } from './ask-agent.mjs';
import { askBudgetConfig, reserveAskBudget } from './ask-budget.mjs';
import { answerFromRecords } from './ask-saved.mjs';

const maxBytes = 24 * 1024;
const bad = (message, status = 400) => Object.assign(new Error(message), {status});
let modelCheck;

// Model discovery uses no generation and reserves none of the Ask allowance.
// Report only public model names relevant to Ask, never the account's catalog.
async function checkModel(env) {
  if (!askBudgetConfig(env).enabled) return {state:'off',model:ASK_MODEL};
  if (!modelCheck || modelCheck.expires < Date.now()) {
    const result = (async () => {
      try {
        const r = await fetch('https://api.openai.com/v1/models', {redirect:'error',
          headers:{Authorization:'Bearer ' + env.OPENAI_API_KEY.trim()},signal:AbortSignal.timeout(8000)});
        if (!r.ok) return {state:'unverified',httpStatus:r.status,model:ASK_MODEL};
        const list = (await r.json()).data;
        if (!Array.isArray(list)) return {state:'unverified',model:ASK_MODEL};
        const available = new Set(list.map(entry => entry.id));
        return {state:available.has(ASK_MODEL) ? 'available' : 'unlisted',model:ASK_MODEL,
          alternatives:['gpt-5.4-nano','gpt-6-luna'].filter(id => available.has(id))};
      } catch { return {state:'unverified',model:ASK_MODEL}; }
    })();
    modelCheck = {result,expires:Date.now() + 300_000};
  }
  return modelCheck.result;
}
function textField(value, max, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw bad('Please enter a shorter question and try again.');
  }
  return value.trim();
}

async function parseBody(request) {
  if (Number(request.headers?.['content-length']) > maxBytes) throw bad('Question is too large.', 413);
  let body = request.body;
  if (body === undefined && typeof request[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) throw bad('Question is too large.', 413);
      chunks.push(Buffer.from(chunk));
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > maxBytes) throw bad('Question is too large.', 413);
    try { body = JSON.parse(body); } catch { throw bad('Send the question as JSON.'); }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Missing question.');
  const question = textField(body.question, 1000, true);
  const map = body.context ?? {};
  if (!['live', 'replay'].includes(map.mode) || !['google', 'x', 'both'].includes(map.source)) throw bad('Unknown map selection.');
  let asOf = new Date().toISOString();
  if (map.mode === 'replay') {
    if (typeof map.asOf !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(map.asOf) || !Number.isFinite(Date.parse(map.asOf))) throw bad('Select a valid replay time.');
    asOf = new Date(Math.min(Date.parse(asOf), Date.parse(map.asOf))).toISOString();
  }
  const context = {mode:map.mode, source:map.source, asOf};
  for (const field of ['topicId', 'topicTitle', 'placeId', 'placeName', 'country']) context[field] = textField(map[field], 512);
  const history = body.history ?? [];
  if (!Array.isArray(history) || history.length > 8) throw bad('Conversation is too long.');
  return {question, context, savedOnly:body.savedOnly === true, history:history.map(turn => {
    if (!turn || !['user','assistant'].includes(turn.role)) throw bad('Invalid follow-up.');
    return {role:turn.role, content:textField(turn.content, 2400, true)};
  })};
}

export async function sendAsk(request, response, {
  store, env, readNews, googleLocations, reserve = reserveAskBudget, run = runAskAgent
}) {
  const reply = (status, value) => {
    response.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'});
    response.end(JSON.stringify(value));
  };
  if (request.method === 'GET' && new URL(request.url || '/api/ask','http://localhost').searchParams.get('check') === 'model') {
    return reply(200, await checkModel(env));
  }
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return reply(405, {error:'Send a question with POST.'});
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers?.['content-type'] || '')) return reply(415, {error:'Send the question as JSON.'});
  if (request.headers?.['sec-fetch-site'] === 'cross-site') return reply(403, {error:'Open Ask from the Trends Radar map.'});
  let input;
  try { input = await parseBody(request); }
  catch (error) { return reply(error.status || 400, {error:error.message}); }
  try {
    if (store.externalScheduler) await store.refresh();
    const records = createAskRecords({store, readNews, googleLocations});
    const lookup = args => records(args, input.context);
    const budget = input.savedOnly ? {reserved:false,reason:'savedOnly'} : await reserve({env, request:store.request});
    let notice = {
      savedOnly:'This answer uses saved Trends Radar records.',
      disabled:'Web research is off. This answer uses saved Trends Radar records.',
      limit:'The monthly AI allowance has been reached. This answer uses saved records.',
      unavailable:'The AI allowance could not be checked. This answer uses saved records.'
    }[budget.reason];
    if (budget.reserved) {
      try {
        const result = await run({...input, lookup, apiKey:env.OPENAI_API_KEY});
        return reply(200, result);
      } catch (error) {
        const message = error instanceof AskServiceError ? error.message :
          error?.name === 'TimeoutError' ? 'The AI service took too long to answer.' : 'The AI service could not complete this question.';
        notice = message + ' This answer uses saved records.';
      }
    }
    const result = await answerFromRecords({...input, lookup, topics:store.topics});
    return reply(200, {...result,notice});
  } catch {
    return reply(503, {error:'The saved feeds are temporarily unavailable. Please try again.'});
  }
}
