// Verify the click and its saved feed membership before allowing a paid lookup.
export async function sendXPosts(request, response, { env, findTitle, readPosts }) {
  function send(code, body) {
    response.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify(body));
  }

  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return send(405, { error: 'Post lookup requires a GET request.' });
  }
  const { origin, host, 'sec-fetch-site': site } = request.headers;
  if (site === 'cross-site' || (origin && origin !== 'http://' + host && origin !== 'https://' + host)) {
    return send(403, { error: 'Open this topic in Trends Radar.' });
  }
  if (env.X_PAID_COLLECTION_ENABLED?.trim().toLowerCase() !== 'true') {
    return send(503, { error: 'Paid X collection is off.' });
  }
  if (!env.X_BEARER_TOKEN?.trim()) return send(503, { error: 'The X bearer token is missing.' });

  let id;
  try {
    id = new URL(request.url, 'http://localhost').searchParams.get('topic');
  } catch {
    return send(400, { error: 'Invalid topic URL.' });
  }
  let title;
  if (id?.length <= 4096 && /^live-[A-Za-z0-9_-]+$/.test(id)) {
    try {
      title = await findTitle(id);
    } catch {
      return send(503, { error: 'The saved X trend list is temporarily unavailable. Try again shortly.' });
    }
  }
  if (!title) return send(404, { error: 'This topic has no collected X trend.' });
  try {
    const result = await readPosts(id, title);
    return send(200, result);
  } catch (error) {
    return send(error.status || 502, { error: String(error.message || 'X could not be reached.').slice(0, 250) });
  }
}
