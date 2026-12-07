import { NEWS_OUTLETS } from './news.mjs';
import { plainFeedText } from './rss.mjs';
import { ctvPublishedTime } from './article-publication.mjs';

const hosts = new Set([
  ...NEWS_OUTLETS.flatMap(outlet => outlet.hosts),
  'apnews.com', 'reuters.com', 'bbc.com', 'npr.org', 'nbcnews.com', 'cbsnews.com',
  'cnn.com', 'pbs.org', 'nytimes.com', 'washingtonpost.com', 'thestar.com', 'theglobeandmail.com',
  'canada.ca', 'statcan.gc.ca', 'weather.gc.ca', 'elections.ca', 'usa.gov', 'nasa.gov',
  'weather.gov', 'noaa.gov', 'usgs.gov', 'cdc.gov', 'bls.gov', 'census.gov',
  'tsn.ca', 'sportsnet.ca', 'espn.com', 'nbcsports.com', 'cbssports.com',
  'nfl.com', 'steelers.com', 'steelersdepot.com', 'nhl.com', 'nba.com', 'wnba.com',
  'mlb.com', 'mlssoccer.com', 'cfl.ca', 'olympics.com'
]);
const pageBytes = 768 * 1024;

function permittedUrl(input, base) {
  try {
    if (typeof input !== 'string' || !input.trim() || input.length > 2048) return null;
    const url = new URL(input, base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !hosts.has(url.hostname.replace(/^www\./, ''))) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

function attributes(tag) {
  const result = Object.create(null);
  for (const match of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
    result[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4];
  }
  return result;
}

function articleSchema(html) {
  for (const [, tag, json] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (attributes(tag).type?.toLowerCase() !== 'application/ld+json') continue;
    let root;
    try { root = JSON.parse(json); } catch { continue; }
    const entries = Array.isArray(root) ? root : [root];
    for (const entry of entries) {
      const nodes = [entry, ...(Array.isArray(entry?.['@graph']) ? entry['@graph'] : [])];
      const article = nodes.find(node => [node?.['@type']].flat().some(type =>
        typeof type === 'string' && /(?:Article|BlogPosting|LiveBlogPosting|ReportageNewsArticle)$/i.test(type)));
      if (article) return article;
    }
  }
  return {};
}

function publicationTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))?$/i.test(value)) return null;
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return null;
  return value.length === 10 ? value : new Date(instant).toISOString();
}

const restricted = /^(?:just a moment|access denied|verify (?:that )?you are human|checking your browser|robot check|sign in to continue|page not found|403 forbidden|404 not found)\b/i;
const paywall = /\b(?:subscribe|sign in|register) to (?:keep reading|continue reading|read (?:the (?:full |rest of (?:this |the ))?|this )?article)\b/i;
function extractPage(html, url, topic) {
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const schema = articleSchema(markup);
  if (String(schema.isAccessibleForFree) === 'false') return null;
  const visible = markup.replace(/<(script|style|noscript|template|nav|footer|aside|form|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ');
  const meta = Object.create(null);
  for (const [tag] of visible.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    if (attrs.content) meta[(attrs.property || attrs.name || attrs.itemprop || '').toLowerCase()] = attrs.content;
  }
  const headTitle = plainFeedText(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(visible)?.[1] || '');
  const title = plainFeedText((typeof schema.headline === 'string' && schema.headline) || meta['og:title'] || headTitle ||
    /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(visible)?.[1] || '').slice(0, 280);
  if (!title || restricted.test(title) || restricted.test(headTitle)) return null;

  const article = /<article\b[^>]*>([\s\S]*?)(?:<\/article\s*>|$)/i.exec(visible)?.[1];
  const main = /<main\b[^>]*>([\s\S]*?)(?:<\/main\s*>|$)/i.exec(visible)?.[1];
  const region = article || main || visible;
  const paragraphs = [...region.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)]
    .map(([, raw]) => plainFeedText(raw)).filter(Boolean);
  if (paragraphs.some(p => p.length < 350 && (restricted.test(p) || paywall.test(p)))) return null;
  const text = typeof schema.articleBody === 'string' ? plainFeedText(schema.articleBody) : '';
  // An article designation or a dedicated article element distinguishes a story from a homepage full of teasers.
  if (!article && !schema['@type'] && meta['og:type']?.toLowerCase() !== 'article') return null;
  const body = text.length >= 120 ? text : paragraphs.filter(p => p.length >= 40).join(' ');
  if (body.length < 120 || body.split(/\s+/).length < 18 || restricted.test(body) || paywall.test(body.slice(0, 320))) return null;
  const publishedAt = new URL(url).hostname.replace(/^www\./, '') === 'ctvnews.ca'
    ? ctvPublishedTime(visible)
    : publicationTime(schema.datePublished) || publicationTime(meta['article:published_time']) || publicationTime(meta.datepublished);
  // A roundup can mention the selected person or event well below the introduction.
  const mention = topic ? body.toLowerCase().indexOf(topic.toLowerCase()) : -1;
  const start = mention > 1200 ? Math.max(0,body.lastIndexOf(' ', mention - 380)) : 0;
  return { url, title, publishedAt, excerpt: body.slice(start, start + 1600).trim() };
}

async function readPage(start, fetchImpl, signal, topic) {
  let url = start;
  for (let redirects = 0; redirects <= 2 && !signal.aborted; redirects++) {
    const response = await fetchImpl(url, { redirect: 'manual', credentials: 'omit', signal, headers: { Accept: 'text/html' } });
    const reader = response.body?.getReader();
    try {
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        url = permittedUrl(response.headers.get('location'), url);
        if (!url) return null;
        continue;
      }
      if (!response.ok || !reader || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) return null;
      const decoder = new TextDecoder();
      let size = 0, html = '';
      while (size < pageBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value.subarray(0, pageBytes - size);
        size += chunk.byteLength;
        html += decoder.decode(chunk, { stream: true });
      }
      return extractPage(html + decoder.decode(), url, topic);
    } finally {
      if (reader) {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
  }
  return null;
}

// Leads come from the search provider. Only the publisher's fetched HTML supplies evidence.
export async function readAskPages(leads, { signal, fetchImpl = fetch, topic = '' } = {}) {
  const deadline = AbortSignal.timeout(4000);
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const urls = new Set();
  for (const lead of leads || []) {
    const url = permittedUrl(lead?.url);
    if (url) urls.add(url);
    if (urls.size === 2) break;
  }
  const results = await Promise.all([...urls].map(url => readPage(url, fetchImpl, stop, topic).catch(() => null)));
  return results.filter((page, index) => page && results.findIndex(other => other?.url === page.url) === index);
}
