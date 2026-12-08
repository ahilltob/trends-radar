import { createRadarServer } from './main.mjs';
import { createSupabaseStore } from './supabase.mjs';

function hostedStore(pathname) {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN } = process.env;
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !RADAR_READ_TOKEN) {
    throw new Error('Configure the hosted map’s Supabase read connection.');
  }
  return createSupabaseStore({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN }, fetch,
    { trackRanks:pathname === '/api/replay' || pathname === '/api/ask', trackGoogleContext:pathname === '/api/ask',
      liveSnapshot:pathname === '/api/live' ? 'live' : pathname === '/api/status' ? 'status' : undefined });
}

// Each function serves only its API route. Supabase Cron owns collection.
export function hostedRoute(pathname) {
  let store, app;
  return async function route(request, response) {
    try {
      // Keep already-applied pages if a later one fails during a cold start.
      store ??= hostedStore(pathname);
      // Ask loads the journal only for questions that need feed history.
      app ??= createRadarServer({ store, loadOnStart:pathname !== '/api/ask' }).catch(error => {
        app = undefined;
        throw error;
      });
      const { handle } = await app;
      const { search } = new URL(request.url, 'http://localhost');
      if (pathname === '/api/ask') return await handle(request, response);
      await handle({ method: request.method, headers: request.headers, url: pathname + search }, response);
    } catch (error) {
      if (response.headersSent) return response.destroy();
      console.error('Hosted snapshot request failed', {
        route: pathname, cursor: store?.cursor, status: error.status, code: error.code
      });
      response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      const message = store
        ? 'Saved snapshots are temporarily unavailable. Please try again.'
        : 'The hosted map’s Supabase read connection needs configuration.';
      response.end(JSON.stringify({ error: message }));
    }
  };
}
