import { publicPageUrl, fetchPublicPage } from './ask-public-page.mjs';
import { plainFeedText } from './rss.mjs';
import { ctvPublishedTime } from './article-publication.mjs';

const pageBytes = 768 * 1024;
const words = new Intl.Segmenter(undefined, {granularity:'word'});

function hasArticleText(body) {
  if (body.length < 120) return false;
  let count = 0;
  for (const part of words.segment(body.slice(0, 8000))) {
    if (part.isWordLike && ++count === 18) return true;
  }
  return false;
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

function publisherUrl(href, base) {
  const resolved = publicPageUrl(href, base);
  if (!resolved) return null;
  const target = new URL(pageKey(resolved));
  const host = value => new URL(value).hostname.replace(/^www\./, '');
  // Only the same host or its www alias. Never guess registrable domains.
  if (host(target) !== host(base) || [...target.searchParams.keys()].some(k => !/^(id|p)$/i.test(k))) return null;
  return target.href;
}

function publisherLinks(html, url, topic) {
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|template|form|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ');
  const terms = (topic || '').replace(/(\p{Ll})(\p{Lu})/gu,'$1 $2').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  const compactTopic = (topic || '').toLowerCase();
  for (const label of new URL(url).hostname.split('.')) {
    if (label.length >= 4 && compactTopic.includes(label)) terms.push(label);
  }
  const links = new Map();
  // Editorial story links must have a meaningful headline and refer to the
  // subject. In site navigation only keep explicit news and purpose pages.
  const body = clean.replace(/<(nav|aside|header|footer)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ');
  for (const [region, navigation] of [[body,false],[clean,true]]) {
    for (const [,tag,inner] of region.matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a\s*>/gi)) {
      const attrs = attributes(' ' + tag);
      if (!attrs.href || /\b(?:ugc|sponsored)\b/i.test(attrs.rel)) continue;
      const href = publisherUrl(plainFeedText(attrs.href), url);
      if (!href || href === pageKey(url) || links.has(href)) continue;
      const path = new URL(href).pathname.replace(/\/+$/,'').toLowerCase();
      if (!path || /\/(?:users?|forums?|members?|comments?|tags?|accounts?|search|login|logout|share)(?:\/|$)/.test(path)) continue;
      const title = plainFeedText(inner || attrs.title || '').slice(0,220);
      let kind;
      if (/\/(?:news|newsroom|updates|press-releases|announcements|nouvelles|actualit[eé]s|noticias|haberler)$/.test(path)) kind = 'index';
      else if (/\/(?:support-us|our-(?:mission|goals|campaign|demands)|about(?:-us)?|what-we-do|our-work)$/.test(path)) kind = 'purpose';
      else if (!navigation && title.length >= 12 && terms.some(term => (title.toLowerCase()+' '+path).includes(term))) kind = 'story';
      if (kind) links.set(href,{url:href,title,kind});
      if (links.size >= 40) break;
    }
  }
  const all = [...links.values()];
  // Preserve publisher ordering among related stories, particularly on the news index.
  return ['index','purpose','story'].flatMap(kind => all.filter(link=>link.kind===kind).slice(0,kind==='story'?4:2));
}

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
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(visible);
  const headingText = plainFeedText(heading?.[1] || '');
  const title = plainFeedText((typeof schema.headline === 'string' && schema.headline) || meta['og:title'] || headingText || headTitle).slice(0, 280);
  if (!title || restricted.test(title) || restricted.test(headTitle)) return null;

  const article = /<article\b[^>]*>([\s\S]*?)(?:<\/article\s*>|$)/i.exec(visible)?.[1];
  const main = /<main\b[^>]*>([\s\S]*?)(?:<\/main\s*>|$)/i.exec(visible)?.[1];
  const region = article || main || (heading ? visible.slice(heading.index + heading[0].length) : visible);
  const blocks = [...region.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)]
    .map(([, tag, raw]) => ({tag:tag.toLowerCase(), text:plainFeedText(raw),
      prose:plainFeedText(raw.replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, ' '))}));
  if (blocks.some(b => b.text.length < 350 && (restricted.test(b.text) || paywall.test(b.text)))) return null;
  const text = typeof schema.articleBody === 'string' ? plainFeedText(schema.articleBody) : '';
  // Original announcements sometimes have no article markup. Require a matching
  // document title, one main heading, and substantial prose outside of links.
  const publisherTitle = plainFeedText(meta['og:title'] || headTitle).toLowerCase();
  const standalone = headingText.length >= 12 && publisherTitle.includes(headingText.toLowerCase())
    && new URL(url).pathname !== '/' && !/<h1\b/i.test(visible.slice(heading.index + heading[0].length))
    && blocks.filter(b => b.tag === 'p' && b.prose.length >= 70).length >= 2;
  if (!article && !schema['@type'] && meta['og:type']?.toLowerCase() !== 'article' && !standalone) return null;
  // Short list items can carry an announcement's date, location and official hashtag.
  const body = text.length >= 120 ? text : blocks.filter(b => b.prose && (b.tag === 'li' || b.text.length >= 30))
    .map(b => b.text).join(' ');
  if (!hasArticleText(body) || restricted.test(body) || paywall.test(body.slice(0, 320))) return null;
  const publicationTag = [...region.matchAll(/<time\b[^>]*>/gi)].map(([tag]) => attributes(tag))
    .find(attrs => attrs.itemprop?.toLowerCase().split(/\s+/).includes('datepublished'));
  const publishedAt = new URL(url).hostname.replace(/^www\./, '') === 'ctvnews.ca'
    ? ctvPublishedTime(visible)
    : publicationTime(schema.datePublished) || publicationTime(meta['article:published_time']) ||
      publicationTime(meta.datepublished) || publicationTime(publicationTag?.datetime);
  // Some announcements display a localized date in the byline with no machine
  // timestamp. Keep the printed date as evidence; never infer an ISO timestamp.
  let displayedDate;
  if (!publishedAt && heading) {
    const introduction = visible.slice(heading.index + heading[0].length, heading.index + heading[0].length + 6000);
    const leadText = plainFeedText(introduction.replace(/<[^>]*>/g, ' ')).slice(0, 1200);
    displayedDate = /[•·|]\s*([\p{L}\p{M}\d, .\/-]{4,45}?\b(?:19|20)\d{2})\s*[•·|]\s*\d+\s*min(?:ute)?s?\b/iu.exec(leadText)?.[1]?.trim();
  }
  // A roundup can mention the selected person or event well below the introduction.
  const subject = topic.replace(/^[#@]/, '').toLowerCase();
  const mention = subject ? body.toLowerCase().indexOf(subject) : -1;
  let excerpt = body.slice(0, 1600);
  if (mention > 1200) {
    const start = Math.max(0, mention - 300);
    excerpt = body.slice(0, 380).trim() + ' … ' + body.slice(start, start + 1216).trim();
  }
  if (displayedDate) excerpt = ('Byline: ' + displayedDate + '. ' + excerpt).slice(0, 1600);
  const relatedLinks = publisherLinks(markup,url,topic);
  return { url, title, publishedAt, excerpt:excerpt.trim(), ...(relatedLinks.length && {relatedLinks}) };
}

async function readPage(start, fetchImpl, signal, topic, parse = extractPage) {
  let url = start;
  for (let redirects = 0; redirects <= 2 && !signal.aborted; redirects++) {
    const response = await fetchImpl(url, { redirect: 'manual', credentials: 'omit', signal, headers: { Accept: 'text/html' } });
    const reader = response.body?.getReader();
    try {
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        url = publicPageUrl(response.headers.get('location'), url);
        if (!url) return null;
        continue;
      }
      if (!response.ok || !reader || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) return null;
      const charset = /;\s*charset\s*=\s*["']?([\w.-]+)/i.exec(response.headers.get('content-type'))?.[1];
      let decoder;
      try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
      let size = 0, html = '';
      while (size < pageBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value.subarray(0, pageBytes - size);
        size += chunk.byteLength;
        html += decoder.decode(chunk, { stream: true });
      }
      return parse(html + decoder.decode(), url, topic);
    } finally {
      if (reader) {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
  }
  return null;
}

function pageKey(href) {
  const url = new URL(href);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|gclid$|fbclid$)/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

// Follow only links present on pages the reader actually obtained. The index
// can identify a new story, but only that story's independently read text is evidence.
export async function readPublisherContext(articles, {topic = '', signal, fetchImpl = fetchPublicPage} = {}) {
  const deadline = AbortSignal.timeout(5000);
  const stop = signal ? AbortSignal.any([deadline,signal]) : deadline;
  const known = new Set(articles.map(article=>pageKey(article.url)));
  const excerpts = new Set(articles.map(article=>article.excerpt));
  const candidates = articles.flatMap(article=>(article.relatedLinks || []).filter(link=>
    publisherUrl(link.url,article.url) && !known.has(pageKey(link.url))));
  let remaining = 4;
  async function read(link, parse) {
    if (!link || !remaining || stop.aborted) return null;
    known.add(pageKey(link.url));
    const fetchHop = (url, options) => {
      if (!remaining || !publisherUrl(url,link.url)) throw new Error('Publisher link unavailable');
      remaining--;
      return fetchImpl(url,options);
    };
    return readPage(link.url,fetchHop,AbortSignal.any([stop,AbortSignal.timeout(2400)]),topic,parse).catch(()=>null);
  }
  const [index, purpose] = await Promise.all([
    read(candidates.find(link=>link.kind==='index'), publisherLinks),
    read(candidates.find(link=>link.kind==='purpose'))
  ]);
  const stories = [...(index || []), ...candidates].filter(link=>link.kind==='story');
  let update;
  for (const story of stories) {
    if (!remaining || stop.aborted) break;
    if (known.has(pageKey(story.url))) continue;
    update = await read(story);
    if (update && !excerpts.has(update.excerpt)) break;
  }
  return [update,purpose].filter(page=>{
    if (!page || excerpts.has(page.excerpt)) return false;
    excerpts.add(page.excerpt);
    return true;
  });
}

// Leads come from the search provider. Open up to two in parallel, then try the
// next leads if the first pair was unreadable, redirected to the same story, or syndicated.
export async function readAskPages(leads, { signal, fetchImpl = fetchPublicPage, topic = '' } = {}) {
  const deadline = AbortSignal.timeout(6500);
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const candidates = new Map();
  for (const lead of leads || []) {
    const url = publicPageUrl(lead?.url);
    if (!url) continue;
    const key = pageKey(url);
    if (!candidates.has(key)) candidates.set(key, url);
    if (candidates.size === 4) break;
  }
  const urls = [...candidates.values()];
  const pages = [];
  const seenUrls = new Set(), excerpts = new Set();
  for (let i = 0; i < urls.length && !stop.aborted; i += 2) {
    const batch = await Promise.all(urls.slice(i, i + 2).map(url => {
      const attempt = AbortSignal.any([stop, AbortSignal.timeout(2900)]);
      return readPage(url, fetchImpl, attempt, topic).catch(() => null);
    }));
    for (const result of batch) {
      if (!result) continue;
      const urlKey = pageKey(result.url);
      const bodyKey = result.excerpt.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
      if (seenUrls.has(urlKey) || excerpts.has(bodyKey)) continue;
      pages.push(result);
      seenUrls.add(urlKey);
      excerpts.add(bodyKey);
      if (pages.length === 2) return pages;
    }
  }
  return pages;
}
