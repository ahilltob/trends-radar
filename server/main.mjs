import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { createXPostReader, sendXPosts } from './x-posts-api.mjs';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { X_CITIES, X_LOCATIONS, createXClient } from './x.mjs';
import { GOOGLE_LOCATIONS, fetchGoogleLocation } from './google.mjs';
import { RadarStore } from './store.mjs';
import { createSupabaseStore, supabaseConfigured } from './supabase.mjs';
import { packFirstSightings } from '../public/observation-wire.mjs';
import { readCloudNews, sendNews } from './news-api.mjs';
import { createLocalNews } from './local-news.mjs';
import { sendAsk } from './ask-api.mjs';
import { createXNewsSearch } from './x-news-search.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = path.join(root, 'public');
const minutes = { google: 15, x: 60 };
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.geojson': 'application/geo+json', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8'
};

const isoNow = () => new Date().toISOString();
const enabledFlag = value => value?.trim().toLowerCase() === 'true';

function json(response, status, body) {
  const value = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
  });
  if (Buffer.byteLength(value) < 256 * 1024) return response.end(value);

  // Multi-day replay data can exceed the host's buffered response limit.
  const bytes = Buffer.from(value);
  const chunkSize = 64 * 1024;
  function* chunks() {
    for (let start = 0; start < bytes.length; start += chunkSize) {
      yield bytes.subarray(start, start + chunkSize);
    }
  }
  return pipeline(chunks(), response);
}

async function serveFile(request, response, pathname) {
  const resolved = path.resolve(publicDir, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!resolved.startsWith(publicDir + path.sep)) return json(response, 404, { error: 'File not found.' });
  let file;
  try {
    file = await stat(resolved);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return json(response, 404, { error: 'File not found.' });
    throw error;
  }
  if (!file.isFile()) return json(response, 404, { error: 'File not found.' });
  response.writeHead(200, {
    'Content-Type': mime[path.extname(resolved).toLowerCase()] || 'application/octet-stream',
    'Content-Length': file.size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache'
  });
  if (request.method === 'HEAD') return response.end();
  createReadStream(resolved).on('error', () => response.destroy()).pipe(response);
}

function cleanError(error) {
  return String(error?.message || 'The provider could not be reached.').slice(0, 250);
}

export async function createRadarServer({
  env = process.env,
  store = supabaseConfigured(env) ? createSupabaseStore(env) : new RadarStore(path.resolve(root, env.RADAR_DATA_DIR || '.radar-data')),
  loadOnStart = true,
  googleLocations = GOOGLE_LOCATIONS,
  readGoogle = fetchGoogleLocation,
  searchXNews = createXNewsSearch({env,store}),
  xClient = createXClient({ enabled: enabledFlag(env.X_PAID_COLLECTION_ENABLED), token: env.X_BEARER_TOKEN })
} = {}) {
  if (loadOnStart) await store.load();
  const googleOn = enabledFlag(env.GOOGLE_LIVE_ENABLED);
  const localNews = store.externalScheduler ? null : createLocalNews({
    directory: store.directory ?? path.resolve(root, env.RADAR_DATA_DIR || '.radar-data'),
    enabled: enabledFlag(env.NEWS_LIVE_ENABLED)
  });
  const xOptIn = enabledFlag(env.X_PAID_COLLECTION_ENABLED);
  const xHasKey = Boolean(env.X_BEARER_TOKEN?.trim());
  const archiveMode = enabledFlag(env.RADAR_DEMO_ARCHIVE);
  const enabled = { google: googleOn, x: xOptIn && xHasKey };
  const locationsGoogle = googleLocations.map(location => ({ ...location, source: 'google' }));
  const allowedGoogleIds = new Set(locationsGoogle.map(location => location.id));
  const googleCoverage = [...allowedGoogleIds].sort().join(',');
  const timers = new Map();
  const running = new Map();
  const nextRun = { google: null, x: null };
  const progress = { google: null, x: null };
  const storageErrors = { google: null, x: null };
  const readXPosts = createXPostReader({env, store, xClient});
  let lastDirectory;
  let stopping = false;

  // Old collection cycles can include hundreds of markets outside today's catalog.
  // Per-feed attempt records allow their counts and error text to be scoped exactly.
  function previousGoogleCycle(cycle, health) {
    if (!cycle?.completedAt || cycle.googleCoverage === googleCoverage) return cycle;
    const attempts = health.filter(item => item.lastAttemptAt >= cycle.startedAt && item.lastAttemptAt <= cycle.completedAt);
    const errors = attempts.filter(item => item.state === 'error')
      .sort((a,b) => a.lastAttemptAt.localeCompare(b.lastAttemptAt));
    const ok = attempts.length - errors.length;
    const skipped = allowedGoogleIds.size - attempts.length;
    let state = 'ready';
    if (!attempts.length) state = 'waiting';
    else if (errors.length || skipped) state = ok ? 'partial' : 'error';
    return {...cycle, state, ok, failed:errors.length, skipped, error:errors.at(-1)?.error ?? null};
  }

  function sourceStatus(source, sourceStore = store) {
    const current = sourceStore === store ? progress[source] : null;
    const health = Array.from(sourceStore.health[source].values())
      .filter(place => source !== 'google' || allowedGoogleIds.has(place.locationId));
    const previous = source === 'google' ? previousGoogleCycle(sourceStore.cycles.google, health) : sourceStore.cycles.x;
    const last = current || previous || {};
    const lastSuccessAt = health.reduce((latest, place) =>
      place.lastSuccessAt && (!latest || place.lastSuccessAt > latest) ? place.lastSuccessAt : latest, null);
    let state = current ? 'collecting' : previous?.state || 'waiting';
    let active = enabled[source];
    if (store.externalScheduler) {
      const lastAttempt = Date.parse(previous?.time || lastSuccessAt);
      active = !archiveMode && Number.isFinite(lastAttempt) && Date.now() - lastAttempt < 2 * minutes[source] * 60_000;
      if (!active) state = Number.isFinite(lastAttempt) ? (archiveMode ? 'archived' : 'stale') : 'waiting';
    } else if (!active) {
      state = archiveMode && lastSuccessAt ? 'archived' : source === 'x' && xOptIn && !xHasKey ? 'needs-key' : 'off';
    }
    if (sourceStore === store && storageErrors[source]) state = 'error';
    return {
      enabled: active, configured: source === 'google' || xHasKey || Boolean(store.externalScheduler && previous),
      state, intervalMinutes: minutes[source],
      locationCount: source === 'google' ? locationsGoogle.length : sourceStore.currentXLocations.length,
      lastStartedAt: last.startedAt ?? null, lastCompletedAt: previous?.completedAt ?? null,
      lastSuccessAt, nextPollAt: store.externalScheduler ? (active ? previous?.nextScheduledAt ?? null : null) : nextRun[source],
      successfulLocations: last.ok ?? 0, failedLocations: last.failed ?? 0,
      skippedLocations: last.skipped ?? 0, lastError: (sourceStore === store && storageErrors[source]) || last.error || null,
      ...(source === 'x' ? {
        paidCollectionEnabled: xOptIn,
        unconfirmedCountries: sourceStore.directoryCheckedAt && sourceStore.directoryComplete !== false && sourceStore.directoryIncludesCountries
          ? X_LOCATIONS.filter(place => place.kind === 'country' && !sourceStore.currentXLocations.some(item => item.id === place.id)).map(place => place.name)
          : [],
        unconfirmedCities: sourceStore.directoryCheckedAt && sourceStore.directoryComplete !== false
          ? X_CITIES.filter(city => !sourceStore.currentXLocations.some(item => item.id === city.id)).map(city => city.name)
          : [],
        directoryCheckedAt: sourceStore.directoryCheckedAt ?? null,
        directoryMethod: sourceStore.directoryMethod ?? null
      } : {})
    };
  }

  function archiveMetadata(sourceStore = store) {
    if (!archiveMode) return null;
    const latestCapture = [...sourceStore.latestByLocation.google.values(), ...sourceStore.latestByLocation.x.values()]
      .reduce((latest, feed) => feed.time && (!latest || feed.time > latest) ? feed.time : latest, null);
    const start = env.RADAR_DEMO_ARCHIVE_START?.trim() || null;
    const end = env.RADAR_DEMO_ARCHIVE_END?.trim() || latestCapture || null;
    const startDay = env.RADAR_DEMO_ARCHIVE_START_DAY?.trim() || null;
    const endDay = env.RADAR_DEMO_ARCHIVE_END_DAY?.trim() || null;
    const defaultNewsDay = env.RADAR_DEMO_ARCHIVE_NEWS_DAY?.trim() || endDay || null;
    const label = env.RADAR_DEMO_ARCHIVE_LABEL?.trim() || 'Dec 5–12, 2026';
    return {
      frozen: true,
      label,
      ...(start ? { start } : {}),
      ...(end ? { end } : {}),
      ...(startDay ? { startDay } : {}),
      ...(endDay ? { endDay } : {}),
      ...(defaultNewsDay ? { defaultNewsDay } : {})
    };
  }

  function status(sourceStore = store) {
    const archive = archiveMetadata(sourceStore);
    return { google: sourceStatus('google', sourceStore), x: sourceStatus('x', sourceStore), ...(archive ? { archive } : {}) };
  }

  function locationsFor(sourceStore = store) {
    const catalog = new Map(X_LOCATIONS.map(location => [location.id, location]));
    for (const [id, location] of sourceStore.xLocations) catalog.set(id, { ...catalog.get(id), ...location });
    const confirmed = new Set(sourceStore.currentXLocations.map(location => location.id));
    const xLocations = Array.from(catalog.values(), location => {
      const checked = sourceStore.directoryCheckedAt && sourceStore.directoryComplete !== false && (location.kind !== 'country' || sourceStore.directoryIncludesCountries);
      const directoryStatus = confirmed.has(location.id) ? 'verified' : checked ? 'unsupported' : 'unverified';
      return { ...location, source: 'x', directoryStatus };
    });
    return [...locationsGoogle, ...xLocations];
  }

  function formatLiveBody(request, base, report) {
    if (request.headers?.['x-radar-format'] === 'compact') {
      const { observations, ...rest } = report;
      const firstSightings = packFirstSightings(observations, report.topics);
      return { ...base, ...rest, firstSightings };
    }
    return { ...base, ...report };
  }

  function schedule(source, when) {
    if (stopping || !enabled[source]) return;
    const delay = Math.max(0, when - Date.now());
    nextRun[source] = new Date(Date.now() + delay).toISOString();
    timers.set(source, setTimeout(() => {
      const cycle = poll(source).finally(() => running.delete(source));
      running.set(source, cycle);
    }, delay));
  }

  async function poll(source, repeat = true) {
    const startedAt = isoNow();
    const summary = { startedAt, ok: 0, failed: 0, skipped: 0, error: null };
    if (source === 'google') summary.googleCoverage = googleCoverage;
    let earliestRetry = 0;
    nextRun[source] = null;
    progress[source] = summary;
    storageErrors[source] = null;
    try {
      await store.record({ type: 'cycle', source, time: startedAt, state: 'waiting', ...summary });
      let locations = locationsGoogle;
      if (source === 'x') {
        locations = await xClient.fetchLocations();
        if (locations !== lastDirectory) {
          const method = xClient.directoryMethod?.() || 'v2-directory';
          await store.record({ type: 'directory', time: isoNow(), includesCountries: true, locations,
            method, complete: method !== 'feed-response' });
          lastDirectory = locations;
        }
        if (!locations.length) throw new Error('X listed no verified feeds for the requested countries or cities.');
      }
      let index = 0;
      let paused = false;
      let connectionErrors = 0;
      async function worker() {
        while (!paused && !stopping && index < locations.length) {
          const location = locations[index++];
          const snapshot = { type: 'feed', source, locationId: location.id };
          try {
            snapshot.rows = source === 'google' ? await readGoogle(location) : await xClient.fetchTrends(location);
            connectionErrors = 0;
            summary.ok++;
          } catch (error) {
            snapshot.error = cleanError(error);
            summary.error = snapshot.error;
            summary.failed++;
            const code = error.upstreamStatus ?? error.status;
            const networkFailure = error.name === 'TimeoutError' || (error.name === 'TypeError' && error.cause);
            connectionErrors = networkFailure ? connectionErrors + 1 : 0;
            if (code === 429 || (source === 'x' && [401, 402, 403].includes(code)) || connectionErrors >= 6) paused = true;
            if (error.retryAfterMs > 0) earliestRetry = Math.max(earliestRetry, Date.now() + error.retryAfterMs);
          }
          try {
            const observed = source === 'x' && !snapshot.error && xClient.observedAt?.(location);
            await store.record({ ...snapshot, time: observed || isoNow() });
          } catch (error) {
            paused = true;
            throw error;
          }
        }
      }
      const workers = Array.from({ length: source === 'google' ? 3 : 1 }, worker);
      const results = await Promise.allSettled(workers);
      const rejected = results.find(result => result.status === 'rejected');
      if (rejected) throw rejected.reason;
      summary.skipped = locations.length - index;
      if (source === 'x' && xClient.verificationIssue?.()) {
        const issue = xClient.verificationIssue();
        summary.skipped += issue.skipped;
        summary.error = cleanError(issue.error);
        if (issue.error.retryAfterMs > 0) earliestRetry = Math.max(earliestRetry, Date.now() + issue.error.retryAfterMs);
      }
    } catch (error) {
      summary.error = cleanError(error);
      if (error.retryAfterMs > 0) earliestRetry = Math.max(earliestRetry, Date.now() + error.retryAfterMs);
    }
    const completedAt = isoNow();
    const state = summary.error ? (summary.ok ? 'partial' : 'error') : (summary.skipped ? 'partial' : 'ready');
    const scheduledTime = Math.max(Date.parse(startedAt) + minutes[source] * 60000, earliestRetry);
    try {
      await store.record({ type: 'cycle', source, time: completedAt, completedAt, state, ...summary,
        nextScheduledAt: new Date(scheduledTime).toISOString() });
    } catch (error) {
      storageErrors[source] = 'Could not save the collection journal: ' + cleanError(error);
    } finally {
      progress[source] = null;
      if (repeat) schedule(source, scheduledTime);
    }
  }

  // The cloud job invokes a single cycle without starting an HTTP listener.
  async function collectGoogleOnce() {
    if (!enabled.google) throw new Error('Google collection is disabled.');
    const last = store.cycles.google;
    const interval = minutes.google * 60_000;
    const now = Date.now();
    const start = Date.parse(last?.startedAt);
    const next = Date.parse(last?.nextScheduledAt);
    if (last?.completedAt && (
      Math.floor(start / interval) === Math.floor(now / interval)
      || (next > start + interval && next > now)
    )) return {due:false};
    await poll('google', false);
    if (storageErrors.google) throw new Error(storageErrors.google);
    return {due:true, ...sourceStatus('google')};
  }

  async function handle(request, response) {
    let url, pathname;
    try {
      url = new URL(request.url, 'http://localhost');
      pathname = decodeURIComponent(url.pathname);
      if (/[\\\x00]/.test(pathname)) throw new Error();
    } catch {
      return json(response, 400, { error: 'Invalid path.' });
    }
    if (pathname === '/api/ask') {
      return sendAsk(request, response, {env, store, googleLocations, readXPosts, searchXNews,
        readNews:(from, to) => localNews ? localNews.read(from, to) : readCloudNews(store, from, to)});
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      return json(response, 405, { error: 'Method not allowed.' });
    }
    if (pathname === '/api/news') {
      return sendNews(request, response, (from, to) =>
        localNews ? localNews.read(from, to) : readCloudNews(store, from, to));
    }
    if (pathname === '/api/x/posts') {
      return sendXPosts(request, response, {env, readXPosts});
    }
    if (pathname === '/api/replay') {
      if (store.replayFromDatabase) {
        let page;
        try {
          page = await store.readReplayPage(url.searchParams.get('topic'), allowedGoogleIds, url.searchParams.get('cursor'));
        } catch (error) {
          return json(response, 503, { error: cleanError(error) });
        }
        if (page.notFound) return json(response, 404, { error: 'Unknown replay topic.' });
        if (page.invalidCursor) return json(response, 400, { error: 'Invalid replay cursor.' });
        return json(response, 200, page);
      }
      if (store.externalScheduler) {
        try { await store.refresh(); }
        catch (error) { return json(response, 503, {error:cleanError(error)}); }
      }
      const topic = store.topics.get(url.searchParams.get('topic'));
      if (!topic) return json(response, 404, { error: 'Unknown replay topic.' });
      const page = store.rankHistory.page(topic, allowedGoogleIds, url.searchParams.get('cursor'));
      if (!page) return json(response, 400, { error: 'Invalid replay cursor.' });
      return json(response, 200, page);
    }
    if (pathname === '/api/status') {
      if (store.externalScheduler) {
        try { await store.refresh(); }
        catch (error) { return json(response, 503, {error:cleanError(error)}); }
      }
      return json(response, 200, status());
    }
    if (pathname === '/api/live') {
      const sinceParam = url.searchParams.get('since');
      const wantsDelta = store.liveSnapshot !== 'current' && url.searchParams.get('delta') === '1' &&
        sinceParam !== null && /^\d+$/.test(sinceParam);
      const sinceSeq = wantsDelta ? Number(sinceParam) : null;

      // Serve an incremental delta on a cold cloud worker without downloading
      // the full all-time sightings archive.
      if (wantsDelta && Number.isSafeInteger(sinceSeq) && store.externalScheduler &&
          store.liveSnapshot === 'live' && store.cursor === 0 && typeof store.readLiveDelta === 'function') {
        let delta;
        try { delta = await store.readLiveDelta(sinceSeq); }
        catch (error) { return json(response, 503, {error:cleanError(error)}); }
        if (delta?.unchanged) {
          const archive = archiveMetadata(store);
          return json(response, 200, { unchanged: true, revision: String(delta.through), ...(archive ? { archive } : {}) });
        }
        if (delta) {
          const report = delta.store.report(allowedGoogleIds);
          const archive = archiveMetadata(delta.store);
          return json(response, 200, formatLiveBody(request, {
            mode: 'live', delta: true, baseRevision: sinceParam, revision: String(delta.through),
            ...(archive ? { archive } : {}),
            locations: locationsFor(delta.store), status: status(delta.store)
          }, report));
        }
      }

      if (store.externalScheduler) {
        try { await store.refresh(); }
        catch (error) { return json(response, 503, {error:cleanError(error)}); }
      }
      const currentRevision = store.cursor ?? store.eventsApplied;
      const revision = String(currentRevision);
      const scope = store.liveSnapshot === 'current' ? {currentOnly:true} : {};
      const archive = archiveMetadata(store);
      if (sinceParam === revision) {
        return json(response, 200, { unchanged: true, revision, ...scope, ...(archive ? { archive } : {}), status: status() });
      }
      const locations = locationsFor(store);
      if (wantsDelta && Number.isSafeInteger(sinceSeq) && sinceSeq >= 0 && sinceSeq < currentRevision) {
        const report = store.report(allowedGoogleIds, { since: sinceSeq });
        return json(response, 200, formatLiveBody(request, {
          mode: 'live', delta: true, baseRevision: sinceParam, revision, ...(archive ? { archive } : {}), locations, status: status()
        }, report));
      }
      const report = store.report(allowedGoogleIds);
      return json(response, 200, formatLiveBody(request, {
        mode: 'live', revision, ...scope, ...(archive ? { archive } : {}), locations, status: status()
      }, report));
    }
    if (pathname.startsWith('/api/')) return json(response, 404, { error: 'Unknown API endpoint.' });
    return serveFile(request, response, pathname);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(error => {
      console.error('Local request failed:', cleanError(error));
      if (response.headersSent) return response.destroy();
      json(response, 500, { error: 'The local server could not complete the request.' });
    });
  });
  server.once('listening', () => {
    if (store.externalScheduler) return;
    localNews.start();
    for (const source of ['google', 'x']) {
      const last = store.cycles[source];
      const when = Date.parse(last?.nextScheduledAt) || (Date.parse(last?.startedAt) + minutes[source] * 60000) || Date.now();
      schedule(source, when);
    }
  });
  async function close() {
    stopping = true;
    for (const timer of timers.values()) clearTimeout(timer);
    const closed = server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
    await Promise.allSettled([closed, localNews?.close(), ...running.values()]);
  }
  return { server, handle, close, collectGoogleOnce };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    try {
      process.loadEnvFile(path.join(root, '.env'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const { server, close } = await createRadarServer();
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || '127.0.0.1';
    server.on('error', error => { console.error('Server error:', cleanError(error)); process.exitCode = 1; });
    server.listen(port, host, () => console.log('Trends Radar at http://' + host + ':' + server.address().port));
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } catch (error) {
    console.error('Could not start Trends Radar:', cleanError(error));
    process.exitCode = 1;
  }
}
