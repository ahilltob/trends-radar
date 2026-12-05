import { RadarStore } from './store.mjs';

function credentials(env) {
  return {
    url: env.SUPABASE_URL?.trim(),
    key: env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  };
}

export function supabaseConfigured(env) {
  const {url, key} = credentials(env);
  if (Boolean(url) !== Boolean(key)) {
    throw new Error('Set both SUPABASE_URL and a server-side SUPABASE_SECRET_KEY to use the cloud journal.');
  }
  return Boolean(url);
}

export function createSupabaseStore(env, fetchImpl = fetch) {
  if (!supabaseConfigured(env)) throw new Error('Supabase journal credentials are missing.');
  const {url, key} = credentials(env);
  const base = new URL(url);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(loopback && base.protocol === 'http:')) ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('SUPABASE_URL must be the HTTPS project origin, or a local development origin.');
  }
  const headers = {apikey: key};
  if (!key.startsWith('sb_secret_')) {
    let role;
    try { role = JSON.parse(Buffer.from(key.split('.')[1] || '', 'base64url').toString()).role; } catch {}
    if (role !== 'service_role') throw new Error('Use a Supabase secret key or a legacy service role key.');
    headers.Authorization = 'Bearer ' + key;
  }

  async function request(path, options = {}) {
    let response;
    try {
      response = await fetchImpl(new URL('/rest/v1/' + path, base), {
        ...options, headers: {...headers, ...options.headers},
        redirect:'error', signal: AbortSignal.timeout(15_000)
      });
    } catch {
      throw new Error('The Supabase journal could not be reached.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Supabase journal returned HTTP ' + response.status + '. Check the migration and server credentials.');
    }
    return response;
  }
  return new SupabaseStore(request);
}

// Reuse RadarStore's replay and feed-status reducer. This store persists only
// in Postgres. Multiple requests share a tail read and resume from its cursor.
class SupabaseStore extends RadarStore {
  constructor(request) {
    super();
    this.request = request;
    this.externalScheduler = true;
    this.cursor = 0;
    this.refreshedAt = 0;
    this.pending = null;
  }
  load() {
    return this.refresh(true);
  }
  async refresh(force = false) {
    if (this.pending) return this.pending;
    if (!force && Date.now() - this.refreshedAt < 5_000) return;
    this.pending = this.readTail().finally(() => { this.pending = null; });
    return this.pending;
  }
  async readTail() {
    for (;;) {
      const query = new URLSearchParams({select:'seq,payload', seq:'gt.' + this.cursor, order:'seq.asc', limit:'200'});
      const response = await this.request('trends_radar_events?' + query);
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error('Invalid Supabase journal response.');
      if (!rows.length) break;
      for (const row of rows) {
        if (!Number.isSafeInteger(row.seq) || row.seq <= this.cursor) throw new Error('Invalid Supabase journal sequence.');
        this.apply(row.payload);
        this.cursor = row.seq;
      }
    }
    this.refreshedAt = Date.now();
  }
  async record(event) {
    await this.request('rpc/append_trends_radar_events', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({batch:[event]})
    });
    await this.refresh(true);
  }
}
