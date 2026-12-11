import { createRadarServer } from './main.mjs';
import { createSupabaseStore } from './supabase.mjs';

function hostedStore(pathname, currentOnly) {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN } = process.env;
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !RADAR_READ_TOKEN) {
    throw new Error('Configure the hosted map’s Supabase read connection.');
  }
  return createSupabaseStore({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN }, fetch,
    { trackRanks:pathname === '/api/ask', trackGoogleContext:pathname === '/api/ask',
      liveSnapshot:pathname === '/api/live' ? (currentOnly ? 'current' : 'live') :
        pathname === '/api/status' ? 'status' : undefined,
      replayFromDatabase:pathname === '/api/replay' });
}

// Each function serves only its API route. Supabase Cron owns collection.
export function hostedRoute(pathname) {
  const instances = new Map();
  return async function route(request, response) {
    let instance;
    try {
      const { search, searchParams } = new URL(request.url, 'http://localhost');
      const currentOnly = pathname === '/api/live' && searchParams.get('current') === '1';
      instance = instances.get(currentOnly);
      if (!instance) {
        instance = {store:hostedStore(pathname, currentOnly)};
        instances.set(currentOnly, instance);
      }
      // Keep already-applied pages if a later one fails during a cold start.
      // Full live and delta reads load lazily inside handle() so a cold delta
      // refresh never downloads the full sightings archive.
      const loadOnStart = pathname === '/api/status' || (pathname === '/api/live' && currentOnly);
      instance.app ??= createRadarServer({ store:instance.store, loadOnStart }).catch(error => {
        instance.app = undefined;
        throw error;
      });
      const { handle } = await instance.app;
      if (pathname === '/api/ask') return await handle(request, response);
      await handle({ method: request.method, headers: request.headers, url: pathname + search }, response);
    } catch (error) {
      if (response.headersSent) return response.destroy();
      console.error('Hosted snapshot request failed', {
        route: pathname, cursor: instance?.store.cursor, status: error.status, code: error.code
      });
      response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      const message = instance
        ? 'Saved snapshots are temporarily unavailable. Please try again.'
        : 'The hosted map’s Supabase read connection needs configuration.';
      response.end(JSON.stringify({ error: message }));
    }
  };
}
