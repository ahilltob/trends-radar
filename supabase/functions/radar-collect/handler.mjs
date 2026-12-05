import { GOOGLE_LOCATIONS, fetchGoogleLocation } from '../../../server/google.mjs';
import { createXClient } from '../../../server/x.mjs';

export const GOOGLE_SHARDS = 15;
const googleCoverage = GOOGLE_LOCATIONS.map(place => place.id).sort().join(',');
const reply = (status, data) => Response.json(data, { status });
const message = error => String(error?.message || 'Feed request failed').slice(0, 220);

export function googleGroup(shard) {
  const boundary = i => Math.floor(i * GOOGLE_LOCATIONS.length / GOOGLE_SHARDS);
  return GOOGLE_LOCATIONS.slice(boundary(shard), boundary(shard + 1));
}

function database(env, fetchImpl) {
  // Hosted projects can supply a legacy service role JWT or a new named secret.
  const key = env.SUPABASE_SERVICE_ROLE_KEY || JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default;
  if (!key || !env.SUPABASE_URL) throw Error('Database connection missing');
  const headers = { apikey: key, 'content-type': 'application/json' };
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  return async (name, args) => {
    const result = await fetchImpl(new URL('/rest/v1/rpc/' + name, env.SUPABASE_URL), {
      method: 'POST', headers, body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(7000),
    });
    if (!result.ok) {
      const detail = await result.json().catch(() => ({}));
      throw Object.assign(Error('Database operation failed'), { denied:detail.code === '42501' });
    }
    const body = await result.text();
    return body ? JSON.parse(body) : null;
  };
}

export async function handleCollection(request, env, fetchImpl = fetch) {
  if (request.method !== 'POST') return reply(405, { error:'POST required' });
  const token = request.headers.get('x-radar-cron');
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return reply(403, { error:'Scheduler authorization required' });
  const { source, shard } = await request.json().catch(() => ({})) || {};
  if (!['google','x'].includes(source) || !Number.isInteger(shard) || shard < 0 ||
      shard >= (source === 'google' ? GOOGLE_SHARDS : 1)) return reply(400, { error:'Invalid poll group' });

  let rpc, bucket;
  try {
    rpc = database(env, fetchImpl);
    bucket = await rpc('claim_trends_radar_poll', { p_source:source, p_shard:shard, p_token:token });
  } catch (error) {
    return reply(error.denied ? 403 : 503, { error:error.denied ? 'Scheduler authorization required' : 'Could not claim poll' });
  }
  if (!bucket) return reply(200, { status:'Already claimed, paused, or cooling down' });

  const deadline = Date.now() + 85_000;
  const events = [];
  const summary = { ok:0, failed:0, skipped:0, error:null, retryAt:null };
  let places = [], paused = false, xClient;
  const now = () => new Date().toISOString();
  function remember(error) {
    summary.error = message(error);
    if (error.retryAfterMs > 0) {
      const until = new Date(Date.now() + error.retryAfterMs).toISOString();
      if (!summary.retryAt || until > summary.retryAt) summary.retryAt = until;
    }
    const code = error.upstreamStatus || error.status;
    if (code === 429 || (source === 'x' && [401,402,403].includes(code))) paused = true;
  }
  try {
    if (source === 'google') {
      places = googleGroup(shard);
    } else {
      xClient = createXClient({ enabled:env.X_PAID_COLLECTION_ENABLED === 'true', token:env.X_BEARER_TOKEN, fetchImpl });
      places = await xClient.fetchLocations();
      const method = xClient.directoryMethod();
      events.push({ type:'directory', time:now(), includesCountries:true, locations:places,
        method, complete:method !== 'feed-response' });
    }
    let next = 0;
    async function worker() {
      while (!paused && next < places.length && (Date.now() < deadline || xClient?.directoryMethod() === 'feed-response')) {
        const place = places[next++];
        const event = { type:'feed', source, locationId:place.id };
        try {
          event.rows = source === 'google' ? await fetchGoogleLocation(place, fetchImpl) : await xClient.fetchTrends(place);
          summary.ok++;
        } catch (error) {
          remember(error);
          event.error = message(error);
          summary.failed++;
        }
        const observed = source === 'x' && !event.error && xClient.observedAt(place);
        events.push({ ...event, time:observed || now() });
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    summary.skipped = places.length - next;
    const issue = xClient?.verificationIssue();
    if (issue) {
      summary.skipped += issue.skipped;
      remember(issue.error);
    }
  } catch (error) {
    remember(error);
  }

  const result = { p_source:source, p_shard:shard, p_bucket:bucket, p_events:events,
    p_summary:summary, p_coverage:source === 'google' ? googleCoverage : null };
  // Finishing the claim and saving its rows is one database transaction. An
  // uncertain response can be retried using the same payload without a new paid call.
  try {
    await rpc('finish_trends_radar_poll', result);
  } catch {
    try { await rpc('finish_trends_radar_poll', result); }
    catch { return reply(503, { error:'Could not save poll', source, shard }); }
  }
  return reply(200, { source, shard, bucket, ...summary });
}
