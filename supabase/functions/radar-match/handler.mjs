import { readCompletion, readTranslations, reviewerTag, validateReviews } from './review.mjs';

export const embeddingTag = 'supabase:gte-small:384:en-v1';
const dimension = 384;
let session;

async function nativeEmbedding(text) {
  session ??= new Supabase.ai.Session('gte-small');
  return session.run(text, {mean_pool:true, normalize:true});
}

// Native gte-small expects English. Known French outlets are tagged by the
// database. Short Google/X phrases can arrive without a language field.
function needsTranslation(doc) {
  return doc.language === 'fr' || /[àâçèéêëîïôœùûüÿ]/iu.test(doc.text) ||
    /\b(?:au|aux|avec|dans|des|du|est|et|feu|grève|journal|la|le|les|nouveau|nouvelle|par|pas|pluie|pour|sans|sur|une)\b/iu.test(doc.text);
}

function makeRpc(env, fetchImpl) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY || JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default;
  if (!key || !env.SUPABASE_URL) throw new Error('Missing database settings.');
  const headers = {apikey:key, 'content-type':'application/json'};
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  return async (name, args) => {
    const result = await fetchImpl(new URL('/rest/v1/rpc/' + name,env.SUPABASE_URL), {
      method:'POST', headers, body:JSON.stringify(args), redirect:'error', signal:AbortSignal.timeout(18_000)
    });
    if (!result.ok) {
      const error = await result.json().catch(()=>({}));
      throw Object.assign(new Error('Database request failed.'), {denied:error.code === '42501'});
    }
    return result.json();
  };
}

async function modelCall(gateway, rpc, fetchImpl, payload) {
  const body = JSON.stringify(payload);
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body));
  const digest = Array.from(new Uint8Array(hash), byte=>byte.toString(16).padStart(2,'0')).join('');
  const grant = await rpc('issue_trends_radar_model_grant', {p_digest:digest});
  if (typeof grant !== 'string' || !/^[0-9a-f]{64}$/.test(grant)) throw new Error('Missing model grant.');
  const response = await fetchImpl(gateway, {
    method:'POST', headers:{'content-type':'text/plain; charset=utf-8','x-radar-model-grant':grant},
    body, redirect:'error', signal:AbortSignal.timeout(35_000)
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Model gateway returned HTTP ' + response.status + '.');
  }
  return readCompletion(await response.json());
}

async function processEmbeddings(lease, rpc, model, embed, progress, failed) {
  const docs = await rpc('claim_trends_radar_match_embeddings',{p_lease:lease,p_limit:16,p_model:embeddingTag});
  for (const translate of [false,true]) {
    const group = docs.filter(doc=>needsTranslation(doc) === translate);
    for (let start=0; start<group.length; start+=8) {
      const batch = group.slice(start,start+8);
      let texts = batch.map(doc=>doc.text);
      if (translate) {
        try { texts = readTranslations(texts, await model({purpose:'translate', texts})); }
        catch { failed.add('translate'); continue; }
      }
      const vectors = [];
      for (const [i,text] of texts.entries()) {
        try {
          const vector = Array.from(await embed(text));
          if (vector.length !== dimension || !vector.every(Number.isFinite) || !vector.some(n=>n !== 0)) {
            throw new Error('Native embedding failed validation.');
          }
          vectors.push({id:batch[i].id, embedding:vector});
        } catch { failed.add('embed'); }
      }
      if (vectors.length) {
        progress.embedded += await rpc('finish_trends_radar_match_embeddings',{
          p_lease:lease,p_model:embeddingTag,p_items:vectors
        });
      }
    }
  }
}

async function processReviews(lease, rpc, model, progress, failed) {
  // Previously queued reviews can finish even when planning new candidates fails.
  try { progress.planned = await rpc('plan_trends_radar_matches',{p_limit:40,p_model:embeddingTag}); }
  catch { failed.add('plan'); }
  const pairs = await rpc('claim_trends_radar_match_reviews',{p_lease:lease,p_limit:8,p_model:reviewerTag});
  if (pairs.length) {
    const payload = {purpose:'review', pairs:pairs.map(({headline,summary,topicTitle,topicContext})=>({
      headline,summary:summary || '',topicTitle,topicContext:topicContext || ''
    }))};
    const decisions = validateReviews(pairs,await model(payload));
    progress.reviewed = await rpc('finish_trends_radar_match_reviews',{p_lease:lease,p_model:reviewerTag,p_items:decisions});
  }
}

export async function handleMatching(request, env, fetchImpl=fetch, embed=nativeEmbedding) {
  if (request.method !== 'POST') return Response.json({error:'POST required'}, {status:405});
  const token = request.headers.get('x-radar-cron');
  if (!/^[0-9a-f]{64}$/.test(token || '')) return Response.json({error:'Scheduler authorization required'}, {status:403});
  let stage = 'authorize';
  try {
    const rpc = makeRpc(env,fetchImpl);
    const gateway = await rpc('authorize_trends_radar_match',{p_token:token});
    if (!gateway) return Response.json({status:'paused'});
    const url = new URL(gateway);
    if (url.protocol !== 'https:' || url.pathname !== '/api/match-model' || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid gateway.');
    }
    const model = payload=>modelCall(url,rpc,fetchImpl,payload);
    stage = 'sync';
    const progress = {events:0,embedded:0,planned:0,reviewed:0}, failed = new Set();
    try { progress.events = (await rpc('sync_trends_radar_match_inputs', {p_limit:200})).events; }
    catch { failed.add('sync'); }
    const lease = crypto.randomUUID();
    // Run independent leased queues in parallel. A new embedding can be searched
    // on the next tick; previously queued decisions need never wait for translation.
    await Promise.all([
      processEmbeddings(lease,rpc,model,embed,progress,failed).catch(()=>failed.add('embed')),
      processReviews(lease,rpc,model,progress,failed).catch(()=>failed.add('review'))
    ]);
    if (!failed.size) return Response.json({status:'ready',...progress});
    console.error('Radar matching partially unavailable',{failed:[...failed],...progress});
    return Response.json({status:'partial',failed:[...failed],...progress},{status:503});
  } catch (error) {
    if (stage === 'authorize' && error.denied) return Response.json({error:'Scheduler authorization required'}, {status:403});
    // Only stage and counters leave the worker. Leases expire after a failed
    // external call. An unfinished review never becomes a negative decision.
    console.error('Radar matching failed', {stage});
    return Response.json({status:'unavailable',stage},{status:503});
  }
}
