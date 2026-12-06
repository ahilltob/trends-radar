import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCompletion, reviewMessages, reviewSchema, validateReviews } from '../supabase/functions/radar-match/review.mjs';

const relayUrl = 'https://hvaykfwiswlvgpuavtjf.supabase.co/functions/v1/radar-match-runner';
// Public project identifier accepted by the platform JWT gate. The function
// separately checks the short-lived GitHub workflow identity for every operation.
const publicProjectAnon = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh2YXlrZndpc3dsdmdwdWF2dGpmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0NDQ2ODMsImV4cCI6MjExMjAyMDY4M30.EY37EcNGcW9ocKxeJcq6iL1LzqU0xObT48Go6IcFbzI';
const audience = 'trends-radar-semantic-runner';

export function actionRelay(env, http = fetch) {
  let token, refreshAt = 0;
  return async (operation, options) => {
    if (Date.now() >= refreshAt) {
      const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
      url.searchParams.set('audience', audience);
      const auth = await http(url, {headers:{Authorization:'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},
        redirect:'error', signal:AbortSignal.timeout(12_000)});
      if (!auth.ok) throw new Error('GitHub identity unavailable: HTTP ' + auth.status);
      token = (await auth.json()).value;
      if (typeof token !== 'string' || token.split('.').length !== 3) throw new Error('GitHub identity unavailable.');
      refreshAt = Date.now() + 180_000;
    }
    const result = await http(relayUrl, {method:'POST', redirect:'error', signal:AbortSignal.timeout(35_000),
      headers:{Authorization:'Bearer ' + (env.RADAR_SUPABASE_ANON_KEY || publicProjectAnon),
        'x-radar-runner-identity':token,'content-type':'application/json'},
      body:JSON.stringify({operation, ...options})});
    if (!result.ok) throw new Error('Matching relay ' + operation + ' returned HTTP ' + result.status);
    return result.json();
  };
}

function encoder() {
  const entry = fileURLToPath(new URL('./match-runner-embed.py', import.meta.url));
  const child = spawn(process.env.RADAR_PYTHON, [entry], {stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  return {
    async embed(texts) {
      if (!child.stdin.write(JSON.stringify(texts) + '\n')) await once(child.stdin,'drain');
      const line = await lines.next();
      if (line.done) throw new Error('The local embedding process stopped.');
      const vectors = JSON.parse(line.value);
      if (vectors.length !== texts.length || vectors.some(v => !Array.isArray(v) || v.length !== 384 || !v.every(Number.isFinite))) {
        throw new Error('The local embedding process returned invalid vectors.');
      }
      return vectors;
    },
    close() {child.stdin.end(); child.kill();}
  };
}

export async function judge(pairs, http = fetch) {
  const data = pairs.map(({headline,summary,topicTitle,topicContext}) => ({headline,summary:summary || '',topicTitle,topicContext:topicContext || ''}));
  const response = await http('http://127.0.0.1:8087/v1/chat/completions', {
    method:'POST', redirect:'error', headers:{'content-type':'application/json'}, signal:AbortSignal.timeout(150_000),
    body:JSON.stringify({model:'radar-judge', messages:reviewMessages(data), temperature:0, seed:41,
      max_tokens:200 * pairs.length + 100,
      response_format:{type:'json_schema',json_schema:{name:'news_match',strict:true,schema:reviewSchema}}})
  });
  if (!response.ok) throw new Error('Local judge returned HTTP ' + response.status);
  return validateReviews(pairs, readCompletion(await response.json()));
}

export async function processMatches({rpc, embed, review = judge, now = Date.now, log = console.log,
  maxRounds = 30, duration = 8 * 60_000}) {
  const start = now();
  const totals = {events:0, embeddings:0, planned:0, reviews:0, matches:0};
  // Catch up the journal before the slower model work. A 15-minute run usually
  // needs a single page. A new installation can drain 18,000 saved feed records.
  for (let page = 0; page < 60 && now() - start < duration; page++) {
    const sync = await rpc('sync', {limit:300});
    totals.events += sync.events;
    if (!sync.remaining) break;
  }
  async function indexBatch() {
    const lease = randomUUID();
    const docs = await rpc('claimEmbeddings', {lease,limit:48});
    if (!docs.length) return 0;
    const vectors = await embed(docs.map(d => d.text));
    totals.embeddings += await rpc('finishEmbeddings', {lease,items:docs.map((doc,i) => ({id:doc.id,embedding:vectors[i]}))});
    return docs.length;
  }
  // Index a broad selection before searching. Otherwise the earliest articles
  // can only be compared to the first handful of trends to receive vectors.
  const indexUntil = Math.min(now() + 90_000, start + duration / 2);
  for (let batch = 0; batch < 24 && now() < indexUntil; batch++) {
    if (await indexBatch() < 48) break;
  }
  log('Journal events ' + totals.events + ', new embeddings ' + totals.embeddings + ' before search');
  for (let round = 0; round < maxRounds && now() - start < duration; round++) {
    const lease = randomUUID();
    const indexed = await indexBatch();
    const planned = await rpc('plan', {limit:64});
    totals.planned += planned;
    const pairs = await rpc('claimReviews', {lease,limit:8});
    if (pairs.length) {
      let decisions;
      try {
        decisions = await review(pairs);
      } catch (error) {
        if (pairs.length === 1) throw error;
        const half = Math.ceil(pairs.length / 2);
        decisions = [...await review(pairs.slice(0,half)), ...await review(pairs.slice(half))];
      }
      const written = await rpc('finishReviews', {lease,items:decisions});
      totals.reviews += written;
      if (written === decisions.length) totals.matches += decisions.filter(d => d.verdict === 'match').length;
    }
    log('Matching totals ' + JSON.stringify(totals) + ' after ' + Math.round((now()-start)/1000) + 's');
    if (!indexed && !planned && !pairs.length) break;
  }
  return totals;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const local = encoder();
  try {
    await processMatches({rpc:actionRelay(process.env), embed:local.embed});
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    local.close();
  }
}
