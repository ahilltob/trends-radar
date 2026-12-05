import { GOOGLE_CATALOG, isGoogleFeedId } from '../public/geo/places.mjs';

export { isGoogleFeedId };
export const GOOGLE_LOCATIONS = GOOGLE_CATALOG;
const entities = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };

function decodeXml(value) {
  return value.replace(/&(amp|apos|gt|lt|quot|#\d+|#x[\da-f]+);/gi, (original, key) => {
    if (key[0] !== '#') return entities[key] ?? original;
    const number = key[1] === 'x'
      ? Number.parseInt(key.slice(2), 16)
      : Number(key.slice(1));
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number) : '\uFFFD';
  });
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

// The RSS feed's Google namespace adds news headlines and approximate volume
// beneath each item. Read only direct item fields, never news headlines as trends.
export function parseGoogleFeed(xml, geo, { requireSelfGeo = false } = {}) {
  const malformed = () => new Error(`Google returned invalid RSS for ${geo}.`);
  if (typeof xml !== 'string' || xml.length > 2_000_000) throw malformed();
  const tokens = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/(\w[\w:.-]*)\s*>|<(\w[\w:.-]*)((?:[^'"<>]|"[^"]*"|'[^']*')*)>|([^<]+)/gy;
  const fields = { title: 'title', 'ht:approx_traffic': 'searchVolume', link: 'url' };
  const stack = [];
  const results = [];
  let currentItem;
  let field;
  let fieldText;
  let hasChannel = false;
  let hasRoot = false;
  let identified = false;

  function closeElement(name) {
    if (stack.at(-1) !== name) throw malformed();
    if (stack.length === 4 && field) {
      const value = fieldText.trim().replace(/\s+/g, ' ');
      if (value) currentItem[field] = field === 'url' ? safeUrl(value)?.href : value;
      field = undefined;
    }
    if (stack.length === 3 && currentItem && name === 'item') {
      if (!currentItem.title) throw malformed();
      results.push(currentItem);
      currentItem = undefined;
    }
    stack.pop();
  }

  while (tokens.lastIndex < xml.length) {
    const match = tokens.exec(xml);
    if (!match) throw malformed();
    const [token, cdata, closing, opening, attributes, characters] = match;
    if (opening) {
      if (stack.length === 0) {
        if (hasRoot || opening !== 'rss') throw malformed();
        hasRoot = true;
      }
      if (stack.length === 1 && opening === 'channel') {
        if (hasChannel) throw malformed();
        hasChannel = true;
      } else if (stack.length === 2 && stack[1] === 'channel' && opening === 'item') {
        currentItem = {};
      } else if (stack.length === 3 && currentItem && Object.hasOwn(fields, opening)) {
        field = fields[opening];
        fieldText = '';
      } else if (stack.length === 2 && opening === 'atom:link') {
        const attribute = name => attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`))?.[2];
        if (attribute('rel') === 'self') {
          const feedGeo = safeUrl(decodeXml(attribute('href') ?? ''))?.searchParams.get('geo');
          if (feedGeo && feedGeo.toUpperCase() !== geo) {
            throw new Error(`Google returned the ${feedGeo} feed for ${geo}.`);
          }
          if (feedGeo) identified = true;
        }
      }
      stack.push(opening);
      if (/\/\s*$/.test(attributes)) closeElement(opening);
    } else if (closing) {
      closeElement(closing);
    } else if (cdata !== undefined || characters !== undefined) {
      if (!stack.length && token.trim()) throw malformed();
      if (field) fieldText += cdata ?? decodeXml(characters);
    }
  }
  if (stack.length || !hasChannel) throw malformed();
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
