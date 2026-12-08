import { createHash } from 'node:crypto';
import { fetchCachedXPosts } from './x-post-cache.mjs';

const hour = 3_600_000;
const lookback = 7 * 24 * hour;
const clean = (value, limit) => typeof value === 'string' ? value.replace(/\s+/gu,' ').trim().slice(0,limit) : '';

function newsStory(row) {
  const title = clean(row?.name,250);
  if (typeof row?.id !== 'string' || !/^\d{1,20}$/u.test(row.id) || !title) return null;
  // X supplies the latest update, not a historical version of the story.
  // Never date a summary from the timestamps of the posts it happens to group.
  const stamps = [row.updated_at,row.last_updated_at_ms].filter(value=>value!=null).map(value=>{
    if (/^\d{13}$/u.test(value)) return Number(value);
    return typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/iu.test(value) ? Date.parse(value) : NaN;
  });
  if (!stamps.length || !stamps.every(Number.isFinite)) return null;
  return {title:'X News · '+title,url:'https://x.com/i/trending/'+row.id,excerpt:clean(row.summary,1200) || clean(row.hook,500),
    updatedAt:new Date(Math.max(...stamps)).toISOString()};
}

export function createXNewsSearch({env,store,fetchImpl=fetch,now=Date.now}) {
  const local = new Map();
  return async function searchXNews({topic,observedAt,signal}) {
    if (env.X_PAID_COLLECTION_ENABLED?.trim().toLowerCase() !== 'true' || !env.X_BEARER_TOKEN?.trim()) return {status:'disabled',stories:[]};
    const term = clean(topic,512), cutoff = Date.parse(observedAt), clock = now();
    if (!term || !Number.isFinite(cutoff) || cutoff > clock || clock-cutoff >= 720*hour) return {status:'outside_window',stories:[]};
    const key = 'live-news_'+createHash('sha256').update(JSON.stringify([term.toLowerCase(),cutoff])).digest('hex');
    async function fetchStories() {
      signal?.throwIfAborted();
      const url = new URL('https://api.x.com/2/news/search');
      url.search = new URLSearchParams({query:term,max_results:'5',
        max_age_hours:String(Math.min(720,Math.ceil((clock-cutoff+lookback)/hour))),
        'news.fields':'id,name,summary,hook,updated_at'}).toString();
      const timeout = AbortSignal.timeout(5500);
      const res = await fetchImpl(url,{redirect:'error',headers:{Authorization:'Bearer '+env.X_BEARER_TOKEN.trim()},
        signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
      if (!res.ok) {
        const retry = res.headers.get('retry-after');
        const retryAt = /^\d+$/u.test(retry || '') ? now()+Number(retry)*1000 : Date.parse(retry) || 0;
        const reset = Number(res.headers.get('x-rate-limit-reset'))*1000;
        throw Object.assign(new Error('X News search was unavailable.'),{upstreamStatus:res.status,
          retryAfterMs:Math.max(60_000,Math.max(retryAt,reset || 0)-now())});
      }
      const data = await res.json();
      if (!Array.isArray(data?.data) && (data?.errors?.length || data?.meta?.result_count !== 0)) throw new Error('Incomplete X News response.');
      return (data.data || []).slice(0,5).map(newsStory).filter(Boolean);
    }
    async function collect() {
      if (!store?.externalScheduler) return fetchStories();
      // The existing private cache arbitrates paid X reads across workers. News
      // uses its own key namespace and can never be read as a regional post batch.
      return (await fetchCachedXPosts({topicId:key,title:term,fetchPosts:fetchStories,request:store.request,
        token:env.RADAR_X_CACHE_TOKEN,pendingTimeoutMs:1400})).posts;
    }
    if (signal?.aborted) return {status:'unavailable',stories:[]};
    try {
      let batch;
      if (store?.externalScheduler) batch = await collect();
      else {
        let entry = local.get(key);
        if (!entry || entry.retryAt<=clock) {
          if (!entry && local.size>=128) {
            const removable = [...local.entries()].find(([,item])=>item.ready || item.retryAt<=clock || clock-item.cutoff>=720*hour);
            if (!removable) return {status:'unavailable',stories:[]};
            local.delete(removable[0]);
          }
          entry={cutoff};
          const attempt = entry;
          attempt.result = collect().then(stories=>{attempt.ready=true;return stories;},error=>{
            if ([401,402,403,429].includes(error?.upstreamStatus)) attempt.retryAt=now()+error.retryAfterMs;
            // An unknown paid dispatch stays claimed for this snapshot.
            throw error;
          });
          local.set(key,attempt);
        }
        batch = await entry.result;
      }
      const stories = batch.filter(story=>Date.parse(story.updatedAt)<=cutoff && Date.parse(story.updatedAt)>=cutoff-lookback);
      return {status:stories.length ? 'matched' : 'empty',stories};
    } catch (error) {
      return {status:'unavailable',stories:[],...(Number.isInteger(error?.upstreamStatus) && {httpStatus:error.upstreamStatus})};
    }
  };
}
