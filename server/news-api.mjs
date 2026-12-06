import { NEWS_OUTLETS } from './news.mjs';
import { topicId } from './store.mjs';

const dayMs = 24 * 60 * 60 * 1000;
const easternCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit'
});
const easternClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23'
});
const isoInstant = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/i;

function easternMidnight(utcDate) {
  // At 00:00 UTC Toronto is still on the previous civil day, with the same
  // offset as its upcoming midnight (DST transitions later in the morning).
  const hoursToMidnight = 24 - Number(easternClock.format(utcDate));
  return new Date(utcDate + hoursToMidnight * 3600000).toISOString();
}

export function newsWindow(params, now = new Date()) {
  if (params.has('from') || params.has('to')) {
    const from = params.get('from'), to = params.get('to');
    if (params.has('date') || !isoInstant.test(from) || !isoInstant.test(to)) return null;
    const a = Date.parse(from), b = Date.parse(to);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b || b - a > 7 * dayMs) return null;
    return { date: null, from: new Date(a).toISOString(), to: new Date(b).toISOString() };
  }
  const date = params.get('date') ?? easternCalendar.format(now);
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return null;
  const start = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0,10) !== date) return null;
  return { date, from: easternMidnight(start), to: easternMidnight(start + dayMs) };
}

export function readCloudNews(store, from, to) {
  return store.request('rpc/read_trends_radar_news', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_from: from, p_to: to })
  }).then(response => response.json());
}

export async function sendNews(request, response, read) {
  const send = (code, data) => {
    response.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify(data));
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return send(405, { error: 'Use GET to read saved headlines.' });
  }
  const bounds = newsWindow(new URL(request.url, 'http://localhost').searchParams);
  if (!bounds) return send(400, { error: 'Choose an Eastern calendar date or a time range of up to seven days.' });
  try {
    const result = await read(bounds.from, bounds.to);
    const outlets = NEWS_OUTLETS.map(({id, name, country, homepage, credit, licenseUrl}) =>
      ({id, name, country, homepage, credit, licenseUrl}));
    const activeIds = new Set(outlets.map(outlet => outlet.id));
    const status = result.status.filter(outlet => activeIds.has(outlet.outletId));
    const headlines = result.headlines.map(article => Array.isArray(article.matchReviews) ? {
      ...article, matchReviews: article.matchReviews.map(review => ({
        ...review, topicId: topicId(review.topicTitle)
      }))
    } : article);
    return send(200, { mode: 'live', ...bounds, outlets, ...result, headlines, status });
  } catch {
    return send(503, { error: 'Saved headlines are temporarily unavailable.' });
  }
}
