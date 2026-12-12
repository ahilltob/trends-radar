export { createXPostReader } from './x-post-reader.mjs';

export async function sendXPosts(request, response, {env, readXPosts}) {
  function send(code, body) {
    response.writeHead(code, {
      'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify(body));
  }
  if (request.method !== 'GET') {
    response.setHeader('Allow','GET');
    return send(405,{error:'Post lookup requires a GET request.'});
  }
  const {origin,host,'sec-fetch-site':site} = request.headers;
  if (site === 'cross-site' || (origin && origin !== 'http://'+host && origin !== 'https://'+host)) {
    return send(403,{error:'Open this topic in Trends Radar.'});
  }
  try {
    const params = new URL(request.url,'http://localhost').searchParams;
    const archiveMode = env.RADAR_DEMO_ARCHIVE?.trim().toLowerCase() === 'true';
    const savedOnly = archiveMode || params.get('savedOnly') === '1', asOf = params.get('asOf');
    if (!savedOnly && !asOf && !params.get('topic')?.startsWith('live-')) {
      if (env.X_PAID_COLLECTION_ENABLED?.trim().toLowerCase() !== 'true') return send(503,{error:'Paid X collection is off.'});
      if (!env.X_BEARER_TOKEN?.trim()) return send(503,{error:'The X bearer token is missing.'});
    }
    const data = await readXPosts(params.get('topic'),{placeId:params.get('placeId'),postPlaceId:params.get('postPlaceId'),observedAt:params.get('observedAt'),
      mode:asOf ? 'replay' : 'live',asOf,savedOnly});
    return send(200,data);
  } catch (error) {
    return send(error.status || 502,{error:String(error.message || 'X could not be reached.').slice(0,250)});
  }
}
