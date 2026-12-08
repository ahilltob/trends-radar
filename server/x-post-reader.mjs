import { createHash } from 'node:crypto';
import { decodeXml } from './rss.mjs';
import { topicId as canonicalId } from './store.mjs';
import { fetchCachedXPosts } from './x-post-cache.mjs';

const hour = 3_600_000;
const day = 24 * hour;
const fail = (message,status) => Object.assign(new Error(message), {status});
const iso = ms => new Date(ms).toISOString();
const validId = id => typeof id === 'string' && id.length <= 4096 && /^live-[A-Za-z0-9_-]+$/.test(id);
const paidEnabled = env => env.X_PAID_COLLECTION_ENABLED?.trim().toLowerCase() === 'true';

function instant(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(s) || !Number.isFinite(Date.parse(s))) {
    throw fail('Select a saved X feed time.',400);
  }
  return Date.parse(s);
}

function localEpisode(store,id,location,until,exact) {
  const topic = store.topics.get(id);
  if (!topic) return null;
  let best = null;
  for (const feed of store.rankHistory?.feeds.values() || []) {
    if (feed.source !== 'x' || (location && feed.locationId !== location)) continue;
    for (let i=feed.polls.length-1; i>=0; i--) {
      const poll = feed.polls[i], time = Date.parse(poll.time);
      if (time > until || (exact && time !== until) || !poll.topics?.includes(topic)) continue;
      let first=i;
      while (first && feed.polls[first-1].topics?.includes(topic)) first--;
      if (!best || time > Date.parse(best.observedAt) || (time === Date.parse(best.observedAt) && poll.sequence > best.sequence)) {
        best = {locationId:feed.locationId, observedAt:poll.time, runStartedAt:feed.polls[first].time,
          title:store.xSearchTitles.get(id), current:i===feed.polls.length-1, sequence:poll.sequence};
      }
      break;
    }
  }
  return best;
}

function postsInWindow(batch, start, end) {
  return batch.posts.filter(post => {
    const time = Date.parse(post?.createdAt);
    return Number.isFinite(time) && time >= start && time <= end;
  }).slice(0,10);
}

function datedPosts(batch, start, end) {
  return postsInWindow(batch,start,end).map(post => typeof post.text === 'string'
    ? {...post, text:decodeXml(post.text)} : post);
}

// A previously dispatched paid search may still be running or awaiting reconciliation.
// Changing the query must not turn an ambiguous charge into a second paid dispatch.
function checkPriorClaim(entry, clock) {
  if (!entry || !entry.state || entry.state === 'ready') return;
  if (entry.state === 'pending') throw fail('The post lookup is in progress. Try again shortly.',503);
  if (entry.state === 'retry') {
    if (Date.parse(entry.retryAt) <= clock) return;
    throw fail('X rejected the last request. Try again after the cooldown.',503);
  }
  throw fail('The previous post lookup needs review before another paid request.',503);
}

export function createXPostReader({env,store,xClient,now=Date.now}) {
  const pending = new Map();
  const localPosts = store.savedXPosts ?? new Map();

  async function rpc(name, args, useCacheToken = true) {
    try {
      const headers = {'Content-Type':'application/json'};
      if (useCacheToken) headers['x-radar-x-cache-token'] = env.RADAR_X_CACHE_TOKEN;
      const response = await store.request('rpc/'+name,{method:'POST',headers,body:JSON.stringify(args)});
      return await response.json();
    } catch { throw fail('The saved X trend list or post cache is temporarily unavailable. Try again shortly.',503); }
  }

  async function resolve(id,location,until,exact) {
    if (!store.externalScheduler) return localEpisode(store,id,location,until,exact);
    const titles = await rpc('read_trends_radar_x_titles',{},false);
    const aliases = titles.filter(raw => typeof raw === 'string' && canonicalId(raw) === id);
    if (!aliases.length) return null;
    return rpc('resolve_trends_radar_x_post_episode',{p_titles:aliases,p_location:location,p_until:iso(until),p_exact:exact});
  }

  async function collect(key,title,window) {
    const fetchPosts = async () => postsInWindow({posts:await xClient.fetchPosts(title,window)}, Date.parse(window.start),Date.parse(window.end));
    if (store.externalScheduler) {
      return fetchCachedXPosts({topicId:key,title,fetchPosts,request:store.request,token:env.RADAR_X_CACHE_TOKEN});
    }
    const cached = pending.has(key);
    if (!cached) {
      const lookup = (async () => {
        const data = {posts:await fetchPosts(), fetchedAt:iso(now())};
        await store.record({type:'x-posts',cacheKey:key,time:data.fetchedAt,posts:data.posts});
        localPosts.set(key,data);
        return data;
      })().finally(() => pending.delete(key));
      pending.set(key,lookup);
    }
    return {...await pending.get(key),cached};
  }

  return async function readXPosts(id, {placeId,observedAt,asOf,mode='live',savedOnly=false,onEpisode}={}) {
    const clock = now();
    const replay = mode === 'replay';
    const readOnly = savedOnly || replay;
    if (!validId(id)) throw fail('This topic has no collected X trend.',404);
    if (store.externalScheduler && !/^[A-Za-z0-9_-]{43}$/.test(env.RADAR_X_CACHE_TOKEN || '')) {
      throw fail('The private X post cache is not configured.',503);
    }
    const location = ['CA','US'].includes(placeId) ? 'x-'+placeId.toLowerCase() : placeId || null;
    if (location && (typeof location !== 'string' || !/^x-[a-z0-9-]{1,64}$/.test(location))) {
      throw fail('This place has no collected X feed.',404);
    }
    const cutoff = replay ? Math.min(instant(asOf),clock) : clock;
    const until = observedAt ? instant(observedAt) : cutoff;
    if (until > cutoff) throw fail('The selected X snapshot is later than the map time.',400);
    const episode = await resolve(id,location,until,Boolean(observedAt));
    if (!episode || canonicalId(episode.title) !== id) throw fail('This topic has no collected X trend at the selected place and time.',404);
    const {title,observedAt:stamp,runStartedAt,locationId} = episode;
    const end = instant(stamp), run = instant(runStartedAt);
    const start = run - hour;
    const window = {start:iso(start),end:iso(end)};
    const result = {title,locationId,observedAt:stamp,runStartedAt,window};
    // A failed post lookup still leaves Ask a verified topic, feed and search window.
    onEpisode?.(result);
    const episodeHash = createHash('sha256').update(JSON.stringify([id,locationId,runStartedAt])).digest('hex');
    const key = 'live-public_'+episodeHash;
    const regionalKey = 'live-episode_'+episodeHash;
    const keys = [key,regionalKey,id];
    const batches = store.externalScheduler
      ? await rpc('read_trends_radar_saved_x_posts',{p_keys:keys})
      : Object.fromEntries(keys.map(k=>[k,localPosts.get(k)]));
    const ready = batch => Array.isArray(batch?.posts) && Number.isFinite(Date.parse(batch.fetchedAt)) &&
      (!replay || Date.parse(batch.fetchedAt) <= cutoff);
    let empty = {...result,searchScope:null,posts:[],fetchedAt:null,cached:false};
    for (const [cacheKey,searchScope] of [[key,'public'],[regionalKey,'geotagged-ca-us']]) {
      const batch = batches[cacheKey];
      if (!ready(batch)) continue;
      const cached = {...result,searchScope,posts:datedPosts(batch,start,end),fetchedAt:batch.fetchedAt,cached:true};
      if (cached.posts.length) return cached;
      if (!empty.cached) empty = cached;
    }
    // Older topic-wide batches were geotagged recent searches. Only posts actually
    // published around this episode can qualify; an old empty search proves nothing.
    const legacy = batches[id];
    if (ready(legacy) && Date.parse(legacy.fetchedAt) >= run && Date.parse(legacy.fetchedAt) <= end+hour) {
      const posts = datedPosts(legacy,start,end);
      if (posts.length) return {...result,searchScope:'geotagged-ca-us',posts,fetchedAt:legacy.fetchedAt,cached:true};
    }
    if (readOnly || empty.searchScope === 'public') return empty;
    if (empty.cached && (!paidEnabled(env) || !env.X_BEARER_TOKEN?.trim())) return empty;
    if (!paidEnabled(env)) throw fail('Paid X collection is off.',503);
    if (!env.X_BEARER_TOKEN?.trim()) throw fail('The X bearer token is missing.',503);
    if (end < clock-7*day+60_000) return empty;
    if (!episode.current) {
      if (!observedAt || end < clock-2*hour) return empty;
      const latest = await resolve(id,locationId,clock,false);
      if (!latest?.current || latest.runStartedAt !== runStartedAt) return empty;
    }
    checkPriorClaim(batches[regionalKey],clock);
    checkPriorClaim(legacy,clock);
    const searchWindow = {start:iso(Math.max(start,clock-7*day+60_000)),end:iso(Math.min(end,clock-15_000))};
    const found = await collect(key,title,searchWindow);
    return {...result,searchScope:'public',...found,posts:datedPosts(found,start,end)};
  };
}
