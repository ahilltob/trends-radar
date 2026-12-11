import { setTimeout as sleep } from 'node:timers/promises';
import { RadarStore, decodeTopicId, rankedEntry, titleFold, topicId } from './store.mjs';

function networkError() {
  return Object.assign(new Error('The Supabase journal could not be reached.'), {code:'NETWORK', retryable:true});
}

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
      throw networkError();
    }
    if (!response.ok) {
      let code;
      if (response.status === 500 || response.status === 400) {
        const details = await response.json().catch(() => null);
        if (details?.code === '57014' || details?.code === '22023') code = details.code;
      } else {
        await response.body?.cancel();
      }
      const status = response.status;
      const retryable = code === '57014' || [408, 429, 502, 503, 504].includes(status);
      throw Object.assign(new Error('Supabase journal returned HTTP ' + status + '.'), {status, code, retryable});
    }
    return response;
  }
  return new SupabaseStore(request, readOnly, options);
}

function parseReplayCursor(cursor) {
  if (cursor === null || cursor === undefined) return null;
  if (typeof cursor !== 'string' || !cursor.startsWith('db:') || cursor.length > 2048) return false;
  const encoded = cursor.slice(3);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return false;
  let parts;
  try { parts = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); }
  catch { return false; }
  if (!Array.isArray(parts) || parts.length !== 5) return false;
  const [revision, source, location, observed, seq] = parts;
  if (!Number.isSafeInteger(revision) || revision < 0 ||
      !['google', 'x'].includes(source) ||
      typeof location !== 'string' || !location ||
      typeof observed !== 'string' || !observed ||
      !Number.isSafeInteger(seq) || seq <= 0 || seq > revision) return false;
  return { revision, source, location, observed, seq };
}

function applySightings(target, sightings, firstOrder, fallbackRevision = null) {
  for (const [source, locationId, rawTitle, time, seq, rank, row, discSeq] of sightings) {
    const title = rawTitle.trim();
    if (!title) continue;
    const id = topicId(title);
    if (!target.topics.has(id)) target.topics.set(id, {id, title});
    const key = JSON.stringify([source, locationId, id]);
    const previous = target.firstObservations.get(key);
    const order = firstOrder.get(key);
    if (previous && (previous.time < time || (previous.time === time &&
        (order != null ? (order < seq || (order === seq && previous.rank <= rank)) : previous.rank <= rank)))) continue;
    target.firstObservations.set(key, {...rankedEntry(id, title, rank, row), source, locationId, time});
    const updatedSeq = fallbackRevision ?? Math.max(seq, Number.isSafeInteger(discSeq) ? discSeq : seq);
    target.firstObservationRevision.set(key, updatedSeq);
    firstOrder.set(key, seq);
  }
}

// Reuse RadarStore's replay and feed-status reducer. This store persists only
// in Postgres. Multiple requests share a tail read and resume from its cursor.
class SupabaseStore extends RadarStore {
  constructor(request, readOnly, options) {
    super(undefined, options);
    this.request = request;
    this.readOnly = readOnly;
    this.liveSnapshot = readOnly && options.liveSnapshot;
    this.replayFromDatabase = readOnly && options.replayFromDatabase;
    this.externalScheduler = true;
    this.cursor = 0;
    this.refreshedAt = 0;
    this.pending = null;
    this.firstOrder = new Map();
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
      // A new or long-suspended Live worker must not replay the entire archive.
      if (this.liveSnapshot === 'live') {
        if (this.cursor === 0) {
          await this.readLiveSnapshot();
        } else if (Date.now() - this.refreshedAt > 300_000) {
          if (!(await this.tryApplyLiveDelta(this.cursor))) await this.readLiveSnapshot();
        } else {
          await this.readPages();
        }
      } else if (this.liveSnapshot) {
        await this.readLiveSnapshot();
      } else {
        await this.readPages();
      }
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
        this.apply(row.payload, row.seq);
        this.cursor = row.seq;
      }
    }
    this.refreshedAt = Date.now();
  }
  async rpc(name, body) {
    const response = await this.request('rpc/' + name, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body)
    });
    return response.json().catch(error => {
      if (error instanceof SyntaxError) throw new Error('Invalid Supabase journal response.');
      throw networkError();
    });
  }
  async rpcWithRetry(name, body, retryDelays = [150, 400]) {
    for (;;) {
      try {
        return await this.rpc(name, body);
      } catch (error) {
        if (!error.retryable || !retryDelays.length) throw error;
        await sleep(retryDelays.shift());
      }
    }
  }
  async readLiveSightings(through, retryDelays = [150, 400]) {
    if (through <= 0) return [];
    // Bound each query and parallelize only a few ranges. Discovery order
    // determines the display title for aliases of the same story.
    const parts = through <= 2000 ? 1 : 4;
    const width = Math.ceil(through / parts);
    const ranges = [];
    for (let start = 0; start < through; start += width) {
      ranges.push(this.readLiveSightingRange(through, start, Math.min(start + width, through), retryDelays));
    }
    const results = await Promise.allSettled(ranges);
    const sightings = [];
    for (const range of results) {
      if (range.status === 'rejected') throw range.reason;
      for (const sighting of range.value) sightings.push(sighting);
    }
    return sightings;
  }
  async readLiveSightingRange(through, start, end, retryDelays = [150, 400]) {
    let afterSeq = start;
    let afterPos = 2_147_483_647;
    const sightings = [];
    for (;;) {
      const page = await this.rpcWithRetry('read_trends_radar_live_sightings', {
        p_through:through, p_after_seq:afterSeq, p_after_pos:afterPos, p_until_seq:end
      }, retryDelays);
      if (page.through !== through || !Array.isArray(page.sightings)) throw new Error('Invalid saved sightings page.');
      for (const row of page.sightings) sightings.push(row);
      if (page.next === null) return sightings;
      if (!Array.isArray(page.next) || page.next.length !== 2) throw new Error('Invalid saved sightings cursor.');
      const [seq, pos] = page.next;
      if (!Number.isSafeInteger(seq) || !Number.isInteger(pos) || pos < 1 || seq > end ||
          seq < afterSeq || (seq === afterSeq && pos <= afterPos) ||
          !page.sightings.length) throw new Error('Invalid saved sightings cursor.');
      afterSeq = seq;
      afterPos = pos;
    }
  }
  async readLiveSnapshot() {
    const retryDelays = [150, 400];
    const {through, feeds, cycles, directories} = await this.rpcWithRetry('read_trends_radar_live_snapshot', {
      include_sightings:false
    }, retryDelays);
    if (!Number.isSafeInteger(through) || through < this.cursor ||
        ![feeds, cycles, directories].every(Array.isArray)) {
      throw new Error('Invalid saved feed snapshot.');
    }
    const sightings = this.liveSnapshot === 'live' ? await this.readLiveSightings(through, retryDelays) : [];

    // Keep the last complete snapshot available if a newer response is incomplete.
    const next = new RadarStore(undefined, {trackRanks:false});
    const firstOrder = new Map();
    applySightings(next, sightings, firstOrder);
    for (const group of [directories, cycles, feeds]) {
      for (const [seq, event] of group) next.apply(event, seq);
    }
    Object.assign(this, next);
    this.firstOrder = firstOrder;
    this.cursor = through;
  }
  async tryApplyLiveDelta(afterSeq) {
    let delta;
    try {
      delta = await this.rpcWithRetry('read_trends_radar_live_delta', { p_after_seq: afterSeq });
    } catch (error) {
      if (error.status === 404 || error.code === '22023') return false;
      throw error;
    }
    if (!Number.isSafeInteger(delta?.through) || delta.through < afterSeq) {
      throw new Error('Invalid saved live delta.');
    }
    if (delta.unchanged) return true;
    if (delta.truncated) return false;
    if (![delta.feeds, delta.cycles, delta.directories, delta.sightings].every(Array.isArray)) {
      throw new Error('Invalid saved live delta.');
    }
    const heads = new RadarStore(undefined, {trackRanks:false});
    for (const group of [delta.directories, delta.cycles, delta.feeds]) {
      for (const [seq, event] of group) heads.apply(event, seq);
    }
    applySightings(this, delta.sightings, this.firstOrder, delta.through);
    this.health = heads.health;
    this.latestByLocation = heads.latestByLocation;
    this.cycles = heads.cycles;
    this.xLocations = heads.xLocations;
    this.currentXLocations = heads.currentXLocations;
    this.directoryCheckedAt = heads.directoryCheckedAt;
    this.directoryComplete = heads.directoryComplete;
    this.directoryMethod = heads.directoryMethod;
    this.directoryIncludesCountries = heads.directoryIncludesCountries;
    this.cursor = delta.through;
    return true;
  }
  async readLiveDelta(sinceSeq) {
    let delta;
    try {
      delta = await this.rpcWithRetry('read_trends_radar_live_delta', { p_after_seq: sinceSeq });
    } catch (error) {
      if (error.status === 404 || error.code === '22023') return null;
      throw error;
    }
    if (!Number.isSafeInteger(delta?.through) || delta.through < sinceSeq) {
      throw new Error('Invalid saved live delta.');
    }
    if (delta.unchanged) return { unchanged: true, through: delta.through };
    if (delta.truncated) return null;
    if (![delta.feeds, delta.cycles, delta.directories, delta.sightings].every(Array.isArray)) {
      throw new Error('Invalid saved live delta.');
    }
    const store = new RadarStore(undefined, {trackRanks:false});
    for (const group of [delta.directories, delta.cycles, delta.feeds]) {
      for (const [seq, event] of group) store.apply(event, seq);
    }
    store.firstObservations.clear();
    store.firstObservationRevision.clear();
    store.topics.clear();
    applySightings(store, delta.sightings, new Map(), delta.through);
    return { unchanged: false, through: delta.through, store };
  }
  async readReplayPage(requestedTopicId, allowedGoogleIds, cursor = null, limit = 12_000) {
    const canonical = decodeTopicId(requestedTopicId);
    if (!canonical) return { notFound: true };
    const parsed = parseReplayCursor(cursor);
    if (parsed === false) return { invalidCursor: true };
    const fold = titleFold(canonical);
    if (!fold) return { notFound: true };
    const retryDelays = [150, 400];
    const candidates = await this.rpcWithRetry('read_trends_radar_replay_titles', { p_fold: fold }, retryDelays);
    if (!Array.isArray(candidates)) throw new Error('Invalid replay title response.');
    const titles = [...new Set(candidates.filter(title => typeof title === 'string' && topicId(title) === requestedTopicId))]
      .slice(0, 1024);
    if (!titles.length) return { notFound: true };
    let page;
    try {
      page = await this.rpcWithRetry('read_trends_radar_replay_page', {
        p_titles: titles,
        p_google_locations: Array.from(allowedGoogleIds),
        p_revision: parsed?.revision ?? null,
        p_after_source: parsed?.source ?? null,
        p_after_location: parsed?.location ?? null,
        p_after_time: parsed?.observed ?? null,
        p_after_seq: parsed?.seq ?? null,
        p_limit: limit
      }, retryDelays);
    } catch (error) {
      if (error.code === '22023') return { invalidCursor: true };
      throw error;
    }
    if (!Number.isSafeInteger(page?.revision) || !Array.isArray(page?.feeds)) {
      throw new Error('Invalid replay page response.');
    }
    let nextCursor = null;
    if (page.next != null) {
      if (!Array.isArray(page.next) || page.next.length !== 4) throw new Error('Invalid replay page cursor.');
      nextCursor = 'db:' + Buffer.from(JSON.stringify([page.revision, ...page.next])).toString('base64url');
    }
    return { topicId: requestedTopicId, feeds: page.feeds, nextCursor };
  }
  async readPages() {
    // Share one retry budget across the entire read, including its first page.
    const retryDelays = [150, 400];
    const fetchPage = async (after, through) => {
      return this.rpcWithRetry('read_trends_radar_page', { after_seq: after, through_seq: through }, retryDelays);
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
      let last = this.cursor;
      for (const row of page.rows) {
        if (!Array.isArray(row) || row.length !== 2 || !Number.isSafeInteger(row[0]) || row[0] <= last || row[0] > end) {
          throw new Error('Invalid Supabase journal sequence.');
        }
        last = row[0];
      }
      if (last !== end) throw new Error('Incomplete Supabase journal page.');
      for (const [seq, payload] of page.rows) {
        this.apply(payload, seq);
        this.cursor = seq;
      }
    };
    applyPage(first, cursors[0] ?? through);
    // Drain both requests before releasing the shared read. Keep every complete
    // page preceding a failure so the next request can resume from that point.
    const parallelism = 2;
    for (let start = 0; start < cursors.length; start += parallelism) {
      const batch = cursors.slice(start, start + parallelism);
      const results = await Promise.allSettled(batch.map(after => fetchPage(after, through)));
      for (const [i, result] of results.entries()) {
        if (result.status === 'rejected') throw result.reason;
        applyPage(result.value, cursors[start + i + 1] ?? through);
      }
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
