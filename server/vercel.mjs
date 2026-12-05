import { createRadarServer } from './main.mjs';
import { createSupabaseStore } from './supabase.mjs';

async function connect(pathname) {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN } = process.env;
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !RADAR_READ_TOKEN) {
    throw new Error('Configure the hosted map’s Supabase read connection.');
  }
  const store = createSupabaseStore({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN }, fetch,
    { trackRanks:pathname === '/api/replay' });
  return createRadarServer({ store });
}

// Each function serves only its API route. Supabase Cron owns collection.
export function hostedRoute(pathname) {
  let app;
  return async function route(request, response) {
    try {
      app ??= connect(pathname).catch(error => {
        app = undefined;
        throw error;
      });
      const { handle } = await app;
      const { search } = new URL(request.url, 'http://localhost');
      await handle({ method: request.method, headers: request.headers, url: pathname + search }, response);
    } catch {
      if (response.headersSent) return response.destroy();
      response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ error: 'The hosted map cannot read its Supabase snapshots. Check the server’s read connection.' }));
    }
  };
}
