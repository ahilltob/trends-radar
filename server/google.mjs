import { plainFeedText, readRss } from './rss.mjs';
import { GOOGLE_CATALOG, isGoogleFeedId } from '../public/geo/places.mjs';

export { isGoogleFeedId };
export const GOOGLE_LOCATIONS = GOOGLE_CATALOG;
function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

// The RSS feed's Google namespace adds news headlines and approximate volume
// beneath each item. Related headlines describe a trend but are not trends.
export function parseGoogleFeed(xml, geo, { requireSelfGeo = false } = {}) {
  const malformed = () => new Error(`Google returned invalid RSS for ${geo}.`);
  const results = [];
  let identified = false;
  readRss(xml, {
    malformed, fields: { title: 'title', 'ht:approx_traffic': 'searchVolume', link: 'url', description:'description',
      'ht:news_item/ht:news_item_title': 'relatedTitle' },
    onChannelLink(rel, href) {
      if (rel !== 'self') return;
      const feedGeo = safeUrl(href)?.searchParams.get('geo');
      if (feedGeo && feedGeo.toUpperCase() !== geo) throw new Error(`Google returned the ${feedGeo} feed for ${geo}.`);
      if (feedGeo) identified = true;
    },
    onItem({relatedTitles = [], description = '', ...item}) {
      if (!item.title) throw malformed();
      if (item.url) item.url = safeUrl(item.url)?.href;
      const titles = [...new Set(relatedTitles.map(plainFeedText))].filter(title => title && title !== item.title);
      // Sort within the supplied selection so a simple reordering doesn't
      // create a second embedding for the same evidence.
      const details = [plainFeedText(description), ...titles.slice(0,3).sort()];
      const context = [...new Set(details)].filter(text => text && text !== item.title).join('\n');
      if (context) item.context = Array.from(context).slice(0,600).join('').trimEnd();
      results.push(item);
    }
  });
  if (requireSelfGeo && !identified) throw new Error(`Google RSS did not confirm the geography for ${geo}.`);
  return results;
}

export async function fetchGoogleLocation(location, fetchImpl = fetch) {
  const geo = location.geo;
  if (!isGoogleFeedId(geo)) throw new Error('Unknown Google Trends geography.');
  const url = new URL('https://trends.google.com/trending/rss');
  url.searchParams.set('geo', geo);
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    const error = new Error(`Google Trends returned HTTP ${response.status} for ${geo}.`);
    error.status = response.status;
    const retry = response.headers.get('retry-after');
    if (retry) {
      const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
      if (Number.isFinite(ms)) error.retryAfterMs = Math.max(0, ms);
    }
    await response.body?.cancel();
    throw error;
  }
  return parseGoogleFeed(await response.text(), geo, { requireSelfGeo: location.kind !== 'country' });
}
