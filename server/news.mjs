import { decodeXml, readRss } from './rss.mjs';

export const NEWS_OUTLETS = [
  {
    id:'conversation-ca', name:'The Conversation Canada', country:'CA',
    feedUrl:'https://theconversation.com/ca/articles.atom', hosts:['theconversation.com'],
    homepage:'https://theconversation.com/ca', credit:'The Conversation Canada',
    licenseUrl:'https://theconversation.com/ca/republishing-guidelines'
  }, {
    id:'stateline', name:'Stateline', country:'US',
    feedUrl:'https://stateline.org/feed/localFeed', hosts:['stateline.org'],
    homepage:'https://stateline.org/', credit:'Stateline, part of States Newsroom',
    licenseUrl:'https://stateline.org/republishing-guidelines/'
  }, {
    id:'abc-news', name:'ABC News', country:'US',
    feedUrl:'https://abcnews.com/abcnews/usheadlines', hosts:['abcnews.com','abcnews.go.com'],
    preserveLink:true,
    homepage:'https://abcnews.com/US', credit:'Supplied by ABCNEWS.com. © ABC, Inc.',
    licenseUrl:'https://abcnews.com/Technology/RSS/story?id=32076'
  }, {
    id:'rabble', name:'rabble.ca', country:'CA',
    feedUrl:'https://rabble.ca/feed/', hosts:['rabble.ca'], requireAuthor:true,
    homepage:'https://rabble.ca/', credit:'rabble.ca · CC BY-NC 4.0',
    licenseUrl:'https://creativecommons.org/licenses/by-nc/4.0/'
  }, {
    id:'energy-mix', name:'The Energy Mix', country:'CA',
    feedUrl:'https://www.theenergymix.com/tag/byline-internal/feed/', hosts:['theenergymix.com'],
    requiredCategory:'byline-internal', requireAuthor:true,
    homepage:'https://www.theenergymix.com/', credit:'The Energy Mix',
    licenseUrl:'https://www.theenergymix.com/about-the-energy-mix/'
  }, {
    id:'techcrunch', name:'TechCrunch', country:'US',
    feedUrl:'https://techcrunch.com/feed/', hosts:['techcrunch.com'], preserveLink:true,
    homepage:'https://techcrunch.com/', credit:'TechCrunch',
    licenseUrl:'https://techcrunch.com/rss-terms-of-use/'
  }, {
    id:'michigan-advance', name:'Michigan Advance', country:'US',
    feedUrl:'https://michiganadvance.com/feed/localFeed', hosts:['michiganadvance.com'], requireAuthor:true,
    homepage:'https://michiganadvance.com/', credit:'Michigan Advance, part of States Newsroom',
    licenseUrl:'https://michiganadvance.com/republishing-guidelines/'
  }
];

const maxBytes = 3_000_000;
const punctuation = { nbsp:' ', ndash:'–', mdash:'—', lsquo:'‘', rsquo:'’', ldquo:'“', rdquo:'”', hellip:'…' };

function headlineText(value) {
  return decodeXml(value).replace(/<\/?[a-z][a-z0-9:-]*(?:\s+[^<>]*)?\s*\/?>/gi, '')
    .replace(/&(nbsp|ndash|mdash|lsquo|rsquo|ldquo|rdquo|hellip);/gi, (_, key) => punctuation[key.toLowerCase()])
    .replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function articleUrl(value, outlet) {
  if (!value) return null;
  let url;
  try { url = new URL(value, outlet.feedUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^www\./, '');
  if (!outlet.hosts.some(allowed => host === allowed.replace(/^www\./, ''))) return null;
  if (outlet.preserveLink) return url.href.length <= 2048 ? url.href : null;
  url.protocol = 'https:';
  url.hash = '';
  for (const [key, val] of [...url.searchParams]) {
    if (/^utm_|^(?:fbclid|gclid|smid)$/i.test(key) || (/^(?:cmp|partner|emc|ref|source)$/i.test(key) && /^rss$/i.test(val))) {
      url.searchParams.delete(key);
    }
  }
  return url.href.length <= 2048 ? url.href : null;
}

function publicationTime(value) {
  // A date without a clock or time zone cannot position a headline in replay.
  if (!value || !/\d\d:\d\d/.test(value) ||
      !/(?:Z|[+-]\d{2}:?\d{2}|\b(?:UT|UTC|GMT|[ECMP][SD]T))$/i.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseHeadlines(xml, outlet) {
  const articles = new Map();
  readRss(xml, {
    fields: { title:'title', link:'link', guid:'guid', pubDate:'publishedAt', published:'publishedAt',
      'dc:date':'date', rights:'rights', author:'author', 'dc:creator':'author',
      ...(outlet.requiredCategory ? {category:'category'} : {}) },
    allowAtom:true,
    maxChars: maxBytes,
    malformed: () => new Error(outlet.name + ' returned invalid RSS.'),
    onItem(item) {
      if (articles.size >= 100 || !item.title) return;
      if (outlet.requiredCategory && !item.categories?.includes(outlet.requiredCategory)) return;
      if (outlet.id === 'conversation-ca' &&
          !/^Licensed as Creative Commons\s*[-–—:]?\s*attribution,?\s*no derivatives\.?$/i.test(item.rights ?? '')) return;
      const title = headlineText(item.title);
      const guidLink = /^https?:\/\//i.test(item.guid ?? '') ? item.guid : null;
      const url = articleUrl(item.link, outlet) ?? articleUrl(guidLink, outlet);
      if (!title || title.length > 600 || !url || articles.has(url)) return;
      const publishedAt = publicationTime(item.publishedAt) ?? publicationTime(item.date);
      const author = [...new Set((item.authors ?? []).map(headlineText).filter(Boolean))].join(' · ') || null;
      if ((!author && outlet.requireAuthor) || (author && author.length > 600)) return;
      articles.set(url, {outletId:outlet.id, title, url, publishedAt, author});
    }
  });
  return [...articles.values()];
}

export async function fetchHeadlines(outlet, fetchImpl = fetch) {
  const response = await fetchImpl(outlet.feedUrl, {
    headers: { Accept:'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8' },
    redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error(outlet.name + (response.ok ? ' returned an unreadable feed.' : ' returned HTTP ' + response.status + '.'));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, xml = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error(outlet.name + ' returned an oversized feed.');
      }
      xml += decoder.decode(value, {stream:true});
    }
  } finally { reader.releaseLock(); }
  return parseHeadlines(xml + decoder.decode(), outlet);
}
