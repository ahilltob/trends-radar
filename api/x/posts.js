import { createSupabaseStore } from '../../server/supabase.mjs';
import { topicId } from '../../server/store.mjs';
import { fetchCachedXPosts } from '../../server/x-post-cache.mjs';
import { sendXPosts } from '../../server/x-posts-api.mjs';
import { createXClient } from '../../server/x.mjs';

let reader;
let client;

async function findTitle(id) {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN } = process.env;
  reader ??= createSupabaseStore({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN });
  const result = await reader.request('rpc/read_trends_radar_x_titles', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  const titles = await result.json();
  // The reader returns distinct X spellings, newest first, including older feeds.
  return titles.find(title => topicId(title) === id)?.trim();
}

function readPosts(id, title) {
  client ??= createXClient({ enabled: true, token: process.env.X_BEARER_TOKEN });
  return fetchCachedXPosts({
    topicId: id, title, fetchPosts: client.fetchPosts,
    request: reader.request, token: process.env.RADAR_X_CACHE_TOKEN
  });
}

export default function posts(request, response) {
  return sendXPosts(request, response, { env: process.env, findTitle, readPosts });
}
