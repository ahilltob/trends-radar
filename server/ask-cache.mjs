import { createHash } from 'node:crypto';
import { renderClaims } from './ask-explanation.mjs';
import { publicPageUrl } from './ask-public-page.mjs';

const questionPattern = /^why (?:is|was|are|were) (.{1,160}?) trending\??$/iu;
const fold = text => typeof text === 'string' ? text.normalize('NFKC').trim().toLowerCase() : '';
const inline = (text, max) => typeof text === 'string' && text.trim().length > 0 && text.length <= max;

// Only share an answer tied to this exact button (or its named equivalent).
// The episode comes from the current saved snapshot, never from the client.
export async function findAskEpisode({question, context, lookup}) {
  if (context?.mode !== 'live' || !['x','google'].includes(context.source) || !context.topicId) return null;
  const place = context.placeId || (['CA','US'].includes(context.country) ? context.country : null);
  const subject = typeof question === 'string' && questionPattern.exec(question.trim())?.[1];
  if (!place || !subject) return null;
  try {
    const result = await lookup({kind:'topic_history',topic:context.topicId,source:context.source,place});
    const index = result.rows.findIndex(row => row.placeId === place && row.source === context.source &&
      row.topicId === context.topicId && Number.isInteger(row.rank) && row.rank > 0 &&
      !row.latestAttemptFailed && row.lastSeenAt === row.rankAt && Number.isFinite(Date.parse(row.runStartedAt)));
    if (index < 0) return null;
    const row = result.rows[index], source = result.sources?.[index];
    if (!source || source.topicId !== row.topicId || source.source !== row.source || source.placeId !== row.placeId ||
        !Number.isInteger(row.firstRank) || row.firstRank < 1 || !Number.isFinite(Date.parse(row.firstSeenAt))) return null;
    if (!/^(?:this|it|this topic|this hashtag)$/iu.test(subject) && fold(subject) !== fold(row.title)) return null;
    const key = createHash('sha256').update(JSON.stringify(['ask-why-v1',context.mode,context.country || '',
      place,row.source,row.locationId,row.topicId,row.runStartedAt])).digest('hex');
    return {key,row,source};
  } catch {
    return null;
  }
}

// Reconstruct only the fields that belong in a shared research record. Check
// every quote again on read as well as write so old records cannot bypass a
// later change to the evidence rules.
function verifiedRecord(episode, raw) {
  const {claims,researchContext} = raw || {};
  if (!Array.isArray(claims) || claims.length === 0 || claims.length > 3 ||
      fold(researchContext?.topic) !== fold(episode.row.title) || !Array.isArray(researchContext.articles) ||
      researchContext.articles.length === 0 || researchContext.articles.length > 4) return null;
  const articles = [];
  for (const page of researchContext.articles) {
    const url = publicPageUrl(page?.url);
    if (!url || !inline(page.title,300) || !inline(page.excerpt,2000)) return null;
    articles.push({url,title:page.title,excerpt:page.excerpt,
      publishedAt:inline(page.publishedAt,40) ? page.publishedAt : null});
  }
  const supported = [];
  const triggerSources = new Set();
  for (const claim of claims) {
    if (!inline(claim?.statement,700) || !Array.isArray(claim.support) || claim.support.length > 3 ||
        claim.support.some(entry => !inline(entry?.quote,2000) || !Number.isInteger(entry.sourceId))) continue;
    const fact = {kind:claim.kind,statement:claim.statement,
      support:claim.support.map(({sourceId,quote})=>({sourceId,quote}))};
    if (!renderClaims([fact],articles)) continue;
    supported.push(fact);
    if (claim.kind === 'likely_trigger') {
      for (const entry of fact.support) triggerSources.add(entry.sourceId - 1);
    }
  }
  const explanation = renderClaims(supported,articles);
  if (!explanation || explanation.partial || !triggerSources.size) return null;
  const payload = {claims:supported,researchContext:{topic:episode.row.title,articles}};
  if (Buffer.byteLength(JSON.stringify(payload)) > 30000) return null;
  const timed = [...triggerSources].some(index=>{
    const age = Date.parse(episode.row.runStartedAt) - Date.parse(articles[index].publishedAt);
    return age >= -86400000 && age <= 7 * 86400000;
  });
  const quality = (timed ? 50 : 0) + 5 * triggerSources.size + explanation.sources.length;
  return {payload,quality,explanation};
}

async function cacheRpc({episode,env,request}, action, params) {
  if (!episode || typeof request !== 'function' || !/^[A-Za-z0-9_-]{43}$/.test(env?.RADAR_READ_TOKEN || '')) return null;
  try {
    const reply = await request('rpc/' + action + '_trends_radar_ask_cache', {
      method:'POST', headers:{'Content-Type':'application/json','x-radar-read-token':env.RADAR_READ_TOKEN},
      body:JSON.stringify({p_key:episode.key,...params})
    });
    const record = reply.ok && verifiedRecord(episode,await reply.json());
    return record ? {explanation:record.explanation,researchContext:record.payload.researchContext} : null;
  } catch {
    // Cache availability must never prevent normal research or a saved reply.
    return null;
  }
}

export function readAskCache(options) {
  return cacheRpc(options,'read',{});
}

export async function writeAskCache({episode,env,request,claims,researchContext}) {
  if (!episode) return null;
  const record = verifiedRecord(episode,{claims,researchContext});
  return record ? cacheRpc({episode,env,request},'write',{p_payload:record.payload,p_quality:record.quality}) : null;
}
