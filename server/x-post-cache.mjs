import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const unavailable = message => Object.assign(new Error(message), {status:503});

// Called only after the route checks opt-in, bearer token, origin and the
// topic's membership in a collected X feed. Supabase arbitrates all instances.
export async function fetchCachedXPosts({topicId, title, fetchPosts, request, token, pendingTimeoutMs=18_000}) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '') || typeof request !== 'function') {
    throw unavailable('Configure the private X post cache before enabling hosted post lookups.');
  }
  const attempt = randomUUID();
  async function rpc(name, extra = {}) {
    const response = await request('rpc/' + name, {
      method:'POST',
      headers:{'Content-Type':'application/json', 'x-radar-x-cache-token':token},
      body:JSON.stringify({p_topic:topicId, p_attempt:attempt, ...extra})
    });
    return response.json();
  }
  let claim;
  try {
    const deadline = Date.now()+pendingTimeoutMs;
    for (let interval=250; ; interval=Math.min(interval*2,1500)) {
      claim = await rpc('claim_trends_radar_x_posts');
      if (claim?.state !== 'pending' || Date.now() >= deadline) break;
      await delay(Math.min(interval,Math.max(0,deadline-Date.now())));
    }
  } catch { throw unavailable('The private X post cache could not be reached or authorized.'); }

  if (claim?.state === 'ready') return {posts:claim.posts, fetchedAt:claim.fetchedAt, cached:true};
  if (claim?.state === 'pending') throw unavailable('The post lookup is in progress. Try again shortly.');
  if (claim?.state === 'retry') throw unavailable('X rejected the last request. Try again after the cooldown.');
  if (claim?.state !== 'owner') throw unavailable('The previous post lookup needs review before another paid request.');

  async function finish(outcome) {
    try { return await rpc('finish_trends_radar_x_posts',outcome); }
    catch {
      // Only the same database write is retried. The external call is never repeated here.
      try { return await rpc('finish_trends_radar_x_posts',outcome); }
      catch { throw unavailable('The post lookup could not be confirmed in storage.'); }
    }
  }
  let posts;
  try {
    posts = (await fetchPosts(title)).slice(0,10);
  } catch (error) {
    const rejected = [401,402,403,429].includes(error.upstreamStatus);
    const ms = Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : 0;
    const retryAt = rejected ? new Date(Date.now() + Math.max(60000,ms)).toISOString() : null;
    await finish({p_outcome:rejected ? 'retry' : 'uncertain', p_posts:null, p_retry_at:retryAt});
    throw error;
  }
  const saved = await finish({p_outcome:'ready', p_posts:posts, p_retry_at:null});
  return {posts:saved.posts, fetchedAt:saved.fetchedAt, cached:false};
}
