import { RadarStore } from './store.mjs';

function credentials(env) {
  return {
    url: env.SUPABASE_URL?.trim(),
    serverKey: env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY?.trim(),
    readToken: env.RADAR_READ_TOKEN?.trim()
  };
}

export function supabaseConfigured(env) {
  const {url, serverKey, publishableKey, readToken} = credentials(env);
  if (publishableKey || readToken) {
    if (!url || !publishableKey || !readToken) {
      throw new Error('Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and RADAR_READ_TOKEN together for read-only access.');
    }
    return true;
  }
  if (Boolean(url) !== Boolean(serverKey)) {
    throw new Error('Set both SUPABASE_URL and a server-side SUPABASE_SECRET_KEY to use the cloud journal.');
  }
  return Boolean(url);
}

export function createSupabaseStore(env, fetchImpl = fetch, options = {}) {
  if (!supabaseConfigured(env)) throw new Error('Supabase journal credentials are missing.');
  const {url, serverKey, publishableKey, readToken} = credentials(env);
  const readOnly = Boolean(readToken);
  const key = readOnly ? publishableKey : serverKey;
  const base = new URL(url);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(loopback && base.protocol === 'http:')) ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('SUPABASE_URL must be the HTTPS project origin, or a local development origin.');
  }
  const headers = {apikey: key};
  if (readOnly) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(readToken)) throw new Error('Invalid journal reader credential format.');
    headers['x-radar-read-token'] = readToken;
  }
  if (!key.startsWith(readOnly ? 'sb_publishable_' : 'sb_secret_')) {
    let role;
    try { role = JSON.parse(Buffer.from(key.split('.')[1] || '', 'base64url').toString()).role; } catch {}
    if (role !== (readOnly ? 'anon' : 'service_role')) {
      throw new Error(readOnly ? 'Use a Supabase publishable key or a legacy anon key.' : 'Use a Supabase secret key or a legacy service role key.');
    }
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
  return new SupabaseStore(request, readOnly, options);
}

// Reuse RadarStore's replay and feed-status reducer. This store persists only
// in Postgres. Multiple requests share a tail read and resume from its cursor.
class SupabaseStore extends RadarStore {
  constructor(request, readOnly, options) {
    super(undefined, options);
    this.request = request;
    this.readOnly = readOnly;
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
    if (this.readOnly) {
      await this.readPages();
      this.refreshedAt = Date.now();
      return;
    }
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
  async readPages() {
    const fetchPage = async (after, through) => {
      const response = await this.request('rpc/read_trends_radar_page', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({after_seq:after, through_seq:through})
      });
      return response.json();
    };
    const first = await fetchPage(this.cursor, null);
    const { through, cursors } = first;
    if (!Number.isSafeInteger(through) || through < this.cursor || !Array.isArray(cursors)) {
      throw new Error('Invalid Supabase journal window.');
    }
    let previous = this.cursor;
    for (const cursor of cursors) {
      if (!Number.isSafeInteger(cursor) || cursor <= previous || cursor >= through) {
        throw new Error('Invalid Supabase journal cursor.');
      }
      previous = cursor;
    }
    const applyPage = (page, end) => {
      if (page.through !== through || !Array.isArray(page.rows)) throw new Error('Invalid Supabase journal page.');
      for (const [seq, payload] of page.rows) {
        if (!Number.isSafeInteger(seq) || seq <= this.cursor || seq > end) throw new Error('Invalid Supabase journal sequence.');
        this.apply(payload);
        this.cursor = seq;
      }
      if (this.cursor !== end) throw new Error('Incomplete Supabase journal page.');
    };
    applyPage(first, cursors[0] ?? through);
    // Download concurrently, then reduce in commit order. A retry resumes
    // after the last applied row, even if a later batch fails.
    const parallelism = 6;
    for (let start = 0; start < cursors.length; start += parallelism) {
      const batch = cursors.slice(start, start + parallelism);
      const pages = await Promise.all(batch.map(after => fetchPage(after, through)));
      for (const [i, page] of pages.entries()) applyPage(page, cursors[start + i + 1] ?? through);
    }
  }
  async record(event) {
    if (this.readOnly) throw new Error('The cloud journal is read-only with this credential.');
    await this.request('rpc/append_trends_radar_events', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({batch:[event]})
    });
    await this.refresh(true);
  }
}
