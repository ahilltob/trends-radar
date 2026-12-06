import { createSupabaseStore } from '../server/supabase.mjs';
import { readCloudNews, sendNews } from '../server/news-api.mjs';

let reader;
export default function news(request, response) {
  return sendNews(request, response, (from, to) => {
    const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN } = process.env;
    if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !RADAR_READ_TOKEN) {
      throw new Error('Missing hosted news reader settings.');
    }
    reader ??= createSupabaseStore({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, RADAR_READ_TOKEN });
    return readCloudNews(reader, from, to);
  });
}
