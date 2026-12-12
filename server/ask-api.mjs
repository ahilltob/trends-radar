import { createAskRecords } from './ask-records.mjs';
import { ASK_MODEL, AskServiceError, runAskAgent, withFeedObservation, isTopicDetail } from './ask-agent.mjs';
import { findAskEpisode, readAskCache, writeAskCache } from './ask-cache.mjs';
import { askBudgetConfig, reserveAskBudget, settleAskBudget } from './ask-budget.mjs';
import { createAskUsage } from './ask-usage.mjs';
import { finalizeResearchAnswer, maxResearchTokenChars, readResearchToken } from './ask-context.mjs';
import { answerFromRecords } from './ask-saved.mjs';
import { searchNewsLeads } from './ask-news-leads.mjs';
import { publicPageUrl } from './ask-public-page.mjs';
import { answerWithPostExcerpts, answerWithSavedXNews, answerWithXResearchFallback, asksForPostOverview, isXPostQuestion, loadAskPostSample } from './ask-x-posts.mjs';

const maxBytes = 24 * 1024;
const bad = (message, status = 400) => Object.assign(new Error(message), {status});
let modelCheck;

function diagnosticText(value,limit) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]|https?:\/\/|\bBearer\s|\bsk-[\w-]+|[\w.+%-]+@[\w.-]+\.[a-z]{2,}|[A-Za-z0-9_]{48,}/iu.test(value)) return undefined;
  return value.trim().slice(0,limit);
}

function diagnosticLinks(items) {
  if (!Array.isArray(items)) return undefined;
  const links = [];
  for (const item of items.slice(0,12)) {
    const href = publicPageUrl(item?.url);
    if (!href) continue;
    const url = new URL(href);
    if (/(?:^|\.)(?:x|twitter)\.com$/iu.test(url.hostname) && !/^\/i\/trending\/\d+$/u.test(url.pathname)) continue;
    url.search = '';
    if (!diagnosticText(url.pathname,400)) url.pathname='/';
    links.push({url:url.href.slice(0,600),title:diagnosticText(item.title,180)});
  }
  return links;
}

// Inspect only the public search and citation decisions for this request.
// Do not pass through provider messages, excerpts, queries, post text or receipts.
function recordXTrace(records, event) {
  const code = value=>typeof value==='string' && /^[a-z][a-z0-9 _-]{0,47}$/iu.test(value) ? value : undefined;
  const stage = code(event?.stage);
  if (!stage || records.length>=16) return;
  const claims = Array.isArray(event.claims) ? event.claims.slice(0,3).map(claim=>({
    kind:['likely_trigger','reported_context'].includes(claim?.kind) ? claim.kind : undefined,
    statement:diagnosticText(claim?.statement,360),reason:code(claim?.reason),
    support:Array.isArray(claim?.support) ? claim.support.slice(0,3)
      .filter(ref=>Number.isSafeInteger(ref?.sourceId) && ref.sourceId>0 && Number.isSafeInteger(ref.passageId) && ref.passageId>0)
      .map(({sourceId,passageId})=>({sourceId,passageId})) : undefined
  })) : undefined;
  records.push({stage,candidates:diagnosticLinks(event.candidates),opened:diagnosticLinks(event.opened),claims});
}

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
        return {state:available.has(ASK_MODEL) ? 'available' : 'unlisted',model:ASK_MODEL};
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

async function parseBody(request, readerToken, env) {
  const wireLimit = maxBytes + maxResearchTokenChars;
  if (Number(request.headers?.['content-length']) > wireLimit) throw bad('Question is too large.', 413);
  let body = request.body;
  if (body === undefined && typeof request[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > wireLimit) throw bad('Question is too large.', 413);
      chunks.push(Buffer.from(chunk));
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  let bodyBytes;
  if (typeof body === 'string') {
    bodyBytes = Buffer.byteLength(body);
    if (bodyBytes > wireLimit) throw bad('Question is too large.', 413);
    try { body = JSON.parse(body); } catch { throw bad('Send the question as JSON.'); }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Missing question.');
  const token = typeof body.researchToken === 'string' && body.researchToken.length <= maxResearchTokenChars
    ? body.researchToken : '';
  if ((bodyBytes ?? Buffer.byteLength(JSON.stringify(body))) - token.length > maxBytes) throw bad('Question is too large.', 413);
  const question = textField(body.question, 1000, true);
  const map = body.context ?? {};
  if (!['live', 'replay'].includes(map.mode) || !['google', 'x', 'both'].includes(map.source)) throw bad('Unknown map selection.');
  let asOf = new Date().toISOString();
  const archiveEnd = env?.RADAR_DEMO_ARCHIVE?.trim().toLowerCase() === 'true'
    ? Date.parse(env.RADAR_DEMO_ARCHIVE_END || '') : NaN;
  if (Number.isFinite(archiveEnd)) {
    asOf = new Date(Math.min(Date.parse(asOf), archiveEnd)).toISOString();
  }
  if (map.mode === 'replay') {
    if (typeof map.asOf !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(map.asOf) || !Number.isFinite(Date.parse(map.asOf))) throw bad('Select a valid replay time.');
    asOf = new Date(Math.min(Date.parse(asOf), Date.parse(map.asOf))).toISOString();
  }
  const context = {mode:map.mode, source:map.source, asOf};
  if (map.observedAt != null && context.source === 'x') {
    if (typeof map.observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(map.observedAt) ||
        !Number.isFinite(Date.parse(map.observedAt))) throw bad('Select a valid X feed snapshot.');
    context.observedAt = new Date(map.observedAt).toISOString();
  }
  for (const field of ['topicId', 'topicTitle', 'placeId', 'placeName', 'country']) context[field] = textField(map[field], 512);
  if (context.source === 'x' && map.postPlaceId != null) context.postPlaceId = textField(map.postPlaceId,80,true);
  const history = body.history ?? [];
  if (!Array.isArray(history) || history.length > 8) throw bad('Conversation is too long.');
  const priorResearch = readResearchToken(token,context,readerToken);
  return {question, context, ...(priorResearch && {priorResearch}), savedOnly:body.savedOnly === true, history:history.map(turn => {
    if (!turn || !['user','assistant'].includes(turn.role)) throw bad('Invalid follow-up.');
    return {role:turn.role, content:textField(turn.content, 2400, true)};
  })};
}

export async function sendAsk(request, response, {
  store, env, readNews, readXPosts, searchXNews, googleLocations,
  reserve = reserveAskBudget, settle = settleAskBudget, run = runAskAgent
}) {
  let researchTrace;
  const reply = (status, value) => {
    response.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'});
    response.end(JSON.stringify(researchTrace && status===200 ? {...value,researchTrace} : value));
  };
  if (request.method === 'GET' && new URL(request.url || '/api/ask','http://localhost').searchParams.get('check') === 'model') {
    return reply(200, await checkModel(env));
  }
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return reply(405, {error:'Send a question with POST.'});
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers?.['content-type'] || '')) return reply(415, {error:'Send the question as JSON.'});
  const {origin,host,'sec-fetch-site':site} = request.headers || {};
  if (site === 'cross-site' || (origin && origin !== 'http://'+host && origin !== 'https://'+host)) {
    return reply(403, {error:'Open Ask from the Trends Radar map.'});
  }
  const archiveMode = env?.RADAR_DEMO_ARCHIVE?.trim().toLowerCase() === 'true';
  let input;
  try { input = await parseBody(request, env.RADAR_READ_TOKEN, env); }
  catch (error) { return reply(error.status || 400, {error:error.message}); }
  try {
    const overview = asksForPostOverview(input.question);
    const xDetail = input.context.source === 'x' && !input.savedOnly && !overview &&
      !/\b(?:tweets?|posts?)\b/iu.test(input.question) && isTopicDetail(input.question,input.context,input.priorResearch);
    // Resolve the ranking and check for a saved regional batch without spending
    // on posts. The researcher starts with X News after the allowance is reserved.
    let postSample = !xDetail && isXPostQuestion(input)
      ? await loadAskPostSample({...input,savedOnly:input.savedOnly || overview || archiveMode},readXPosts) : null;
    const researchXWhy = Boolean(postSample && overview);
    const records = createAskRecords({store, readNews, googleLocations});
    const lookup = args => records(args, input.context);
    if (researchXWhy && (input.savedOnly || input.context.mode === 'replay')) {
      return reply(200,await answerWithSavedXNews(postSample,input.context,lookup));
    }
    if (researchXWhy && !postSample.observation) return reply(200,answerWithXResearchFallback(postSample,input.context));
    if (postSample && !researchXWhy && (input.savedOnly || !postSample.posts.some(post=>post.substantive))) {
      return reply(200,answerWithPostExcerpts(postSample,input.context));
    }
    // The X reader already verified this snapshot. Topic-detail research reads
    // its publisher passages directly. Neither path needs the full rank archive.
    if (!postSample && !xDetail && store.externalScheduler) await store.refresh();
    const episode = !postSample && !input.savedOnly && typeof store.request === 'function' && env.RADAR_READ_TOKEN
      ? await findAskEpisode({...input,lookup}) : null;
    const cache = {episode,env,request:store.request};
    const useCached = entry => withFeedObservation(entry.explanation,
      [{kind:'topic_history',rows:[episode.row],sources:[episode.source]}],entry.researchContext);
    if (episode) {
      const cached = await readAskCache(cache);
      if (cached) return reply(200,finalizeResearchAnswer(useCached(cached),input.context,env.RADAR_READ_TOKEN));
    }
    const budget = input.savedOnly ? {reserved:false,reason:'savedOnly'} : await reserve({env, request:store.request});
    let notice = {
      savedOnly:'This answer uses saved Trends Radar records.',
      disabled:'Web research is off. This answer uses saved Trends Radar records.',
      limit:input.context.mode === 'live'
        ? 'Live research was skipped because the remaining monthly AI allowance was too low to start this question.'
        : 'AI analysis was skipped because the remaining monthly allowance was too low to start this question.',
      unavailable:'The AI allowance could not be checked. This answer uses saved records.'
    }[budget.reason];
    if (budget.reserved) {
      const usage = createAskUsage();
      if (researchXWhy && /(?:^|,)\s*include-research-trace\s*(?:,|$)/iu.test(request.headers?.prefer || '')) researchTrace = [];
      let answer;
      try {
        let regionalRead;
        const loadRegionalPosts = ({signal} = {}) => {
          if (signal?.aborted || postSample.fetchedAt || archiveMode) return Promise.resolve(postSample);
          const snapshot = {...input.context,observedAt:postSample.observation.observedAt};
          regionalRead ??= loadAskPostSample({...input,context:snapshot},readXPosts,signal).then(sample=>{
            if (sample.observation?.observedAt === postSample.observation?.observedAt &&
                sample.observation?.locationId === postSample.observation?.locationId) postSample = sample;
            return postSample;
          });
          return regionalRead;
        };
        answer = await run({...input, lookup, apiKey:env.OPENAI_API_KEY, usage, episode, postSample, researchXWhy,
          ...(researchXWhy && {searchXNews,searchNewsLeads,loadRegionalPosts}),
          ...(researchTrace && {traceXResearch:record=>recordXTrace(researchTrace,record)})});
      } catch (error) {
        const message = error instanceof AskServiceError ? error.message :
          error?.name === 'TimeoutError' ? 'The AI service took too long to answer.' : 'The AI service could not complete this question.';
        notice = message + ' This answer uses saved records.';
      } finally {
        await settle({env, request:store.request, attempt:budget.attempt, usage:usage.result()});
      }
      if (answer) {
        if (researchXWhy && answer.researchStatus === 'inconclusive' && !answer.sources?.length) {
          const saved = answerWithXResearchFallback(postSample,input.context);
          answer = {...answer,answer:saved.answer,sources:saved.sources};
        }
        if (episode) {
          const winner = answer.researchStatus === 'explained' && answer.cacheClaims
            ? await writeAskCache({...cache,claims:answer.cacheClaims,researchContext:answer.researchContext})
            : await readAskCache(cache);
          if (winner) answer = useCached(winner);
        }
        return reply(200,finalizeResearchAnswer(answer,input.context,env.RADAR_READ_TOKEN));
      }
    }
    if (researchXWhy) return reply(200,answerWithXResearchFallback(postSample,input.context,notice));
    if (postSample) {
      const postNotice = {disabled:'AI summaries are off.',limit:'The remaining monthly AI allowance was too low to summarize these posts.',
        unavailable:'The AI allowance could not be checked.'}[budget.reason] || notice;
      return reply(200,answerWithPostExcerpts(postSample,input.context,postNotice,budget.reserved && !notice));
    }
    if (!input.savedOnly && isTopicDetail(input.question,input.context,input.priorResearch)) {
      return reply(200,{mode:'saved',partial:true,sources:[],answer:'The saved feed records do not answer that question.',
        notice:notice?.replace(' This answer uses saved records.','')});
    }
    const result = await answerFromRecords({...input, lookup, topics:store.topics,
      liveResearchBlocked:input.context.mode === 'live' && budget.reason === 'limit'});
    return reply(200, {...result,notice});
  } catch {
    return reply(503, {error:'The saved feeds are temporarily unavailable. Please try again.'});
  }
}
