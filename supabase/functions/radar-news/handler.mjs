import { NEWS_OUTLETS, fetchHeadlines } from '../../../server/news.mjs';

const reply = (status, body) => Response.json(body, {status});

// The function holds the service credential. The caller must additionally
// present the scheduler token to claim a window before any publisher is read.
export async function handleNewsCollection(request, env, fetchImpl = fetch, readOutlet = fetchHeadlines) {
  if (request.method !== 'POST') return reply(405, {error:'POST required'});
  const token = request.headers.get('x-radar-cron');
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return reply(403, {error:'Scheduler authorization required'});
  let key;
  try { key = env.SUPABASE_SERVICE_ROLE_KEY || JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default; }
  catch { return reply(503, {error:'Database connection missing'}); }
  if (!key || !env.SUPABASE_URL) return reply(503, {error:'Database connection missing'});
  const headers = {apikey:key, 'content-type':'application/json'};
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  async function rpc(name, args) {
    const response = await fetchImpl(new URL('/rest/v1/rpc/' + name, env.SUPABASE_URL), {
      method:'POST', headers, body:JSON.stringify(args), redirect:'error', signal:AbortSignal.timeout(12_000)
    });
    if (!response.ok) {
      const info = await response.json().catch(() => ({}));
      throw Object.assign(new Error('Database call failed'), {denied:info.code === '42501'});
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  let slot;
  try { slot = await rpc('claim_trends_radar_news', {p_token:token}); }
  catch (e) { return reply(e.denied ? 403 : 503, {error:e.denied ? 'Scheduler authorization required' : 'Could not claim poll'}); }
  if (!slot) return reply(200, {status:'Already claimed or paused'});
  const lookupPublications = (outletId, urls) => rpc('lookup_trends_radar_publications', {p_outlet:outletId, p_urls:urls});
  const results = await Promise.all(NEWS_OUTLETS.map(async outlet => {
    try {
      const headlines = await readOutlet(outlet, fetchImpl, lookupPublications);
      return {outletId:outlet.id, observedAt:new Date().toISOString(), headlines};
    } catch (e) {
      return {outletId:outlet.id, observedAt:new Date().toISOString(),
        error:String(e?.message || 'Feed request failed').slice(0,240)};
    }
  }));
  try { await rpc('finish_trends_radar_news', {p_slot:slot, p_outlets:results}); }
  catch { return reply(503, {error:'Could not save the news poll'}); }
  const ok = results.filter(result => !result.error).length;
  return reply(200, {status:ok === results.length ? 'ready' : ok ? 'partial' : 'error', ok, failed:results.length-ok});
}
