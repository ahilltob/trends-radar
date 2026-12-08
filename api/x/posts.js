import { createSupabaseStore } from '../../server/supabase.mjs';
import { createXPostReader,sendXPosts } from '../../server/x-posts-api.mjs';
import { createXClient } from '../../server/x.mjs';

let reader;
function readXPosts(id, options) {
  if (!reader) {
    const {SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,RADAR_READ_TOKEN} = process.env;
    const store = createSupabaseStore({SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,RADAR_READ_TOKEN});
    const xClient = createXClient({enabled:true, token:process.env.X_BEARER_TOKEN});
    reader = createXPostReader({env:process.env,store,xClient});
  }
  return reader(id,options);
}

export default function posts(request,response) {
  return sendXPosts(request,response,{env:process.env,readXPosts});
}
