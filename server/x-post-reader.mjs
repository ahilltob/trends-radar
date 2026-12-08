import { createHash } from 'node:crypto';
import { decodeXml } from './rss.mjs';
import { topicId as canonicalId } from './store.mjs';
import { fetchCachedXPosts } from './x-post-cache.mjs';
import { xPostRegion } from './x.mjs';
import { matchesRegionalPlace, regionalPostQuery } from './x-post-geo.mjs';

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

function postsInWindow(batch, start, end, region) {
  return batch.posts.filter(post => {
    const time = Date.parse(post?.createdAt);
    return Number.isFinite(time) && time >= start && time <= end && matchesRegionalPlace(post.place,region);
  }).slice(0,10);
}

function datedPosts(batch, start, end, region) {
  return postsInWindow(batch,start,end,region).map(post => typeof post.text === 'string'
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

  function readBatches(keys) {
    return store.externalScheduler ? rpc('read_trends_radar_saved_x_posts',{p_keys:keys})
      : Object.fromEntries(keys.map(k=>[k,localPosts.get(k)]));
  }

  async function collect(key,title,window,region) {
    const fetchPosts = async () => postsInWindow({posts:await xClient.fetchPosts(title,window,region)},
      Date.parse(window.start),Date.parse(window.end),region);
    if (store.externalScheduler) {
      return fetchCachedXPosts({topicId:key,title,fetchPosts,request:store.request,token:env.RADAR_X_CACHE_TOKEN});
    }
    // Another request may have completed between the initial check and collection.
    const completed = localPosts.get(key);
    if (Array.isArray(completed?.posts)) return {...completed,cached:true};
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

  return async function readXPosts(id, {placeId,postPlaceId,observedAt,asOf,mode='live',savedOnly=false,onEpisode,signal}={}) {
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
    const region = xPostRegion(locationId,postPlaceId);
    if (!region) throw fail('Select a post region within the selected X trend feed.',400);
    const postRegion = {id:region.kind === 'country' ? region.country : region.id,
      name:region.name,kind:region.kind,country:region.country};
    const end = instant(stamp), run = instant(runStartedAt);
    const start = run - hour;
    const window = {start:iso(start),end:iso(end)};
    const result = {title,locationId,observedAt:stamp,runStartedAt,window,searchScope:'regional',postRegion};
    // A failed post lookup still leaves Ask a verified topic, feed and search window.
    onEpisode?.(result);
    const episodeIds = [id,locationId,runStartedAt];
    // A subdivision uses the same upstream query as its country. Keep the
    // complete country-tagged sample and filter it only when serving a view.
    const searchRegion = region.kind === 'city' ? region : xPostRegion('x-'+region.country.toLowerCase());
    const geoKey = place => 'live-geo_'+createHash('sha256').update(JSON.stringify([...episodeIds,place])).digest('hex');
    const key = geoKey(searchRegion.kind === 'country' ? searchRegion.country : searchRegion.id);
    const viewKey = geoKey(postRegion.id);
    // Some earlier searches stored only the matching province/state rows.
    // Preserve those snapshots for their original region, including in Replay.
    const keys = viewKey === key ? [key] : [viewKey,key];
    const batches = await readBatches(keys);
    const ready = batch => Array.isArray(batch?.posts) && Number.isFinite(Date.parse(batch.fetchedAt)) &&
      (!replay || Date.parse(batch.fetchedAt) <= cutoff);
    const available = keys.map(k=>batches[k]).find(ready);
    if (available) return {...result,posts:datedPosts(available,start,end,region),fetchedAt:available.fetchedAt,cached:true};
    const empty = {...result,posts:[],fetchedAt:null,cached:false};
    if (readOnly) return empty;
    if (!paidEnabled(env)) throw fail('Paid X collection is off.',503);
    if (!env.X_BEARER_TOKEN?.trim()) throw fail('The X bearer token is missing.',503);
    if (viewKey !== key) checkPriorClaim(batches[viewKey],clock);
    if (end < clock-7*day+60_000) return empty;
    if (!episode.current) {
      if (!observedAt || end < clock-2*hour) return empty;
      const latest = await resolve(id,locationId,clock,false);
      if (!latest?.current || latest.runStartedAt !== runStartedAt) return empty;
    }
    // A new geographic sample cannot reuse old worldwide / two-country posts.
    // Check those old claims before dispatch, respecting the RPC's three-key limit.
    const oldHash = createHash('sha256').update(JSON.stringify(episodeIds)).digest('hex');
    const previous = await readBatches(['live-public_'+oldHash,'live-episode_'+oldHash,id]);
    for (const entry of Object.values(previous)) checkPriorClaim(entry,clock);
    signal?.throwIfAborted();
    const searchWindow = {start:iso(Math.max(start,clock-7*day+60_000)),end:iso(Math.min(end,clock-15_000))};
    regionalPostQuery(title,searchRegion); // Reject an oversized query before recording a paid claim.
    const found = await collect(key,title,searchWindow,searchRegion);
    return {...result,...found,posts:datedPosts(found,start,end,region)};
  };
}
