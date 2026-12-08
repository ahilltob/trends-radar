import { publicPageUrl, fetchPublicPage } from './ask-public-page.mjs';
import { plainFeedText } from './rss.mjs';
import { ctvPublishedTime } from './article-publication.mjs';

const pageBytes = 768 * 1024;
const words = new Intl.Segmenter(undefined, {granularity:'word'});
const sentences = new Intl.Segmenter(undefined, {granularity:'sentence'});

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

const liveBlog = node => [node?.['@type']].flat().some(type=>typeof type==='string' && /(?:^|\/)LiveBlogPosting$/iu.test(type));
const gated = node => String(node?.isAccessibleForFree).toLowerCase()==='false' ||
  [node?.hasPart].flat().some(part=>String(part?.isAccessibleForFree).toLowerCase()==='false');

function articleSchema(html, dated) {
  let first, live;
  const byId = new Map();
  for (const [, tag, json] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (attributes(tag).type?.toLowerCase() !== 'application/ld+json') continue;
    let root;
    try { root = JSON.parse(json); } catch { continue; }
    const entries = Array.isArray(root) ? root : [root];
    for (const entry of entries) {
      const nodes = [entry, ...(Array.isArray(entry?.['@graph']) ? entry['@graph'] : [])];
      for (const node of nodes) {
        if (dated && node?.['@id'] && Object.keys(node).length>1) byId.set(node['@id'],node);
        if (![node?.['@type']].flat().some(type=>typeof type==='string' && /(?:Article|BlogPosting)$/iu.test(type))) continue;
        if (!dated || gated(node)) return node;
        first ??= node;
        if (liveBlog(node)) live ??= node;
      }
    }
  }
  if (!live) return first || {};
  const updates = [live.liveBlogUpdate].flat().map(entry=>entry?.['@id'] && byId.has(entry['@id'])
    ? {...byId.get(entry['@id']),...entry} : entry);
  return {...live,liveBlogUpdate:updates};
}

function publicationTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))?$/i.test(value)) return null;
  const instant = Date.parse(value);
  const day = value.slice(0,10), midnight = Date.parse(day);
  if (!Number.isFinite(instant) || !Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0,10) !== day) return null;
  return value.length === 10 ? value : new Date(instant).toISOString();
}

const months = new Map();
for (const locale of ['en-CA','fr-CA']) {
  for (const length of ['short','long']) {
    const format = new Intl.DateTimeFormat(locale,{month:length,timeZone:'UTC'});
    for (let index=0; index<12; index++) {
      const name = format.format(new Date(Date.UTC(2000,index,1))).toLowerCase().replace(/\.$/u,'');
      months.set(name,String(index+1).padStart(2,'0'));
    }
  }
}

function publicationDay(label) {
  const value = plainFeedText(label).toLowerCase().replace(/\./gu,'');
  const english = /^(\p{L}+) (\d{1,2}),? (\d{4})$/u.exec(value);
  const french = /^(\d{1,2})(?:er)? (\p{L}+) (\d{4})$/u.exec(value);
  if (!english && !french) return publicationTime(value);
  const [,name,day,year] = english || [null,french[2],french[1],french[3]];
  const month = months.get(name);
  return month ? publicationTime(year + '-' + month + '-' + day.padStart(2,'0')) : null;
}

function markedArticleDate(region, property = 'datepublished') {
  for (const match of region.matchAll(/<(?:time|span|div|data|p|meta)\b[^<>]*\b(?:datePublished|dateModified|field--name-field-date-released)\b[^<>]*>/gi)) {
    const attrs = attributes(match[0]);
    const released = property === 'datepublished' && attrs.class?.split(/\s+/u).includes('field--name-field-date-released');
    const marked = [attrs.itemprop,attrs.property].some(value=>value?.split(/\s+/u).some(prop=>
      prop.toLowerCase().replace(/^(?:https?:\/\/schema\.org\/|schema:)/u,'') === property));
    if (!released && !marked) continue;
    const afterTag = region.slice(match.index+match[0].length,match.index+match[0].length+350);
    const nested = /^\s*(<time\b[^<>]*>)\s*([^<>]*)/iu.exec(afterTag);
    const label = nested?.[2] || /^[^<>]*/u.exec(afterTag)[0];
    const machine = publicationTime(attrs.datetime || attrs.content || attrs.value || (nested && attributes(nested[1]).datetime));
    const printed = publicationDay(label);
    // The PMO release field displays a calendar day. Its Drupal time can be a
    // formatting default rather than a publication hour.
    const date = released ? printed || machine : machine || printed;
    if (date) return date;
  }
  return null;
}

function ctvUpdatedTime(visible) {
  for (const [,paragraph,time] of visible.matchAll(/(<p\b[^<>]*>)\s*(?:last\s+)?updated\s*:\s*(?:&nbsp;|&#160;|&#xa0;|\s)*(<time\b[^<>]*>)/gi)) {
    if (attributes(paragraph).class?.split(/\s+/u).includes('b-date-custom__date-item')) {
      const date = publicationTime(attributes(time).datetime);
      if (date) return date;
    }
  }
  return null;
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

function articleExcerpt(body, topic, limit) {
  if (body.length <= limit) return body;
  const segments = sentences.segment(body);
  // Prefer full sentences. An individual sentence may itself exceed the budget.
  const passage = (start, size) => {
    const end = Math.min(body.length,start+size);
    const last = segments.containing(end-1);
    if (end === body.length || last.index + last.segment.trimEnd().length <= end) return body.slice(start,end).trim();
    if (last.index > start) return body.slice(start,last.index).trim();
    return body.slice(start,end-1).replace(/\s+\S*$/u,'').trim() + '…';
  };
  const subject = topic.replace(/^[#@]/u,'').toLowerCase();
  const mention = subject ? body.toLowerCase().indexOf(subject) : -1;
  if (mention < limit-300) return passage(0,limit);
  const lead = passage(0,Math.min(350,Math.floor(limit/3)));
  const remaining = limit-lead.length-3;
  let start = segments.containing(mention).index;
  const previous = start > 0 ? segments.containing(start-1).index : -1;
  if (previous >= lead.length && mention-previous <= 300) start = previous;
  if (mention-start >= remaining-100) {
    start = mention-250;
    while (start < mention && !/\s/u.test(body[start])) start++;
  }
  return lead+' … '+passage(start,remaining);
}

function readLiveUpdates(schema,url,topic,cutoff) {
  const entryTime = value => {
    const iso = publicationTime(value);
    return iso?.includes('T') && Date.parse(iso)<=cutoff ? iso : null;
  };
  // Every passage belongs to a timestamped entry. The rolling page's current
  // headline, description and body can describe an outcome written much later.
  const updates = [];
  for (const entry of schema.liveBlogUpdate) {
    const publishedAt = entryTime(entry?.datePublished);
    const updatedAt = entry?.dateModified == null ? publishedAt : entryTime(entry.dateModified);
    if (!publishedAt || !updatedAt || updatedAt<publishedAt || gated(entry)) continue;
    const body = [entry.articleBody,entry.text,entry.description].find(text=>typeof text==='string' && text.trim());
    // A liveblog can consist partly of embedded posts. Keep the publisher's
    // surrounding paragraphs. Some CMSes flatten an embed and its attribution
    // into a single string, with no reliable boundary between them.
    const editorial = (body || '').replace(/<blockquote\b[^>]*\b(?:twitter-tweet|instagram-media|tiktok-embed)\b[^>]*>[\s\S]*?(?:<\/blockquote\s*>|$)/giu,'');
    const prose = editorial.split(/<\/p\s*>|\n\s*\n/iu).map(plainFeedText).filter(paragraph=>
      paragraph && !/\bpic\.twitter\.com\/\S+|[—–]\s*[^—–]{0,100}\(@[\w]{1,15}\)/iu.test(paragraph)).join(' ');
    if (prose.length<22 || restricted.test(prose) || paywall.test(prose)) continue;
    const headline = typeof entry.headline==='string' ? plainFeedText(entry.headline) : '';
    if (restricted.test(headline) || paywall.test(headline)) continue;
    updates.push({publishedAt,updatedAt,headline,prose});
  }
  if (!updates.length) return null;
  updates.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt));
  const latest = updates[0];
  // Favor the most recent relevant dispatch when a rolling page covers
  // multiple events. Keep its timestamp paired with its own words.
  const term = topic.replace(/^[#@]/u,'').toLowerCase().trim();
  const namesTopic = update=>term && (update.headline+' '+update.prose).toLowerCase().includes(term);
  const selected = updates.find(namesTopic) || latest;
  const title = selected.headline || 'Live update from '+new URL(url).hostname.replace(/^www\./u,'');
  const entries = [selected];
  // The latest dispatch often assumes the reader saw the previous update.
  // Preserve that event context without quoting the current rolling headline.
  const companion = selected!==latest ? latest :
    updates.find(update=>update!==selected && update.prose!==selected.prose && namesTopic(update));
  if (companion && Math.abs(Date.parse(companion.publishedAt)-Date.parse(selected.publishedAt))<=8*60*60*1000) entries.push(companion);
  const perEntry = Math.floor((1600-(entries.length-1)*2)/entries.length);
  const excerpt = entries.map(entry=>{
    const stamp = 'Update published '+entry.publishedAt+'\n';
    const headline = entry.headline && !entry.prose.startsWith(entry.headline) ? entry.headline.slice(0,200)+'\n' : '';
    return stamp+headline+articleExcerpt(entry.prose,topic,perEntry-stamp.length-headline.length);
  }).join('\n\n');
  return {url,title:title.slice(0,280),publishedAt:selected.publishedAt,
    updatedAt:entries.map(entry=>entry.updatedAt).sort().at(-1),excerpt};
}

function extractPage(html, url, topic, observedAt) {
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const cutoff = Date.parse(observedAt);
  const schema = articleSchema(markup,Number.isFinite(cutoff));
  if (gated(schema)) return null;
  const visible = markup.replace(/<(script|style|noscript|template|nav|footer|aside|form|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ');
  const meta = Object.create(null);
  for (const [tag] of visible.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    for (const name of [attrs.property,attrs.name,attrs.itemprop]) {
      if (attrs.content && name) meta[name.toLowerCase()] ??= attrs.content;
    }
  }
  const headTitle = plainFeedText(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(visible)?.[1] || '');
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(visible);
  const headingText = plainFeedText(heading?.[1] || '');
  const title = plainFeedText((typeof schema.headline === 'string' && schema.headline) || meta['og:title'] || headingText || headTitle).slice(0, 280);
  if (restricted.test(title) || restricted.test(headTitle)) return null;
  if (Number.isFinite(cutoff) && liveBlog(schema)) {
    // Some publishers republish the container on every dispatch. Its explicit
    // coverage start identifies when the rolling publication actually began.
    const began = publicationTime(schema.coverageStartTime) || publicationTime(schema.datePublished);
    if ((began && Date.parse(began)>cutoff) || paywall.test(plainFeedText(visible))) return null;
    return readLiveUpdates(schema,url,topic,cutoff);
  }
  if (!title) return null;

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
  const host = new URL(url).hostname.replace(/^www\./,'');
  const issued = publicationTime(meta['dcterms.issued']) || publicationTime(meta['dcterms:issued']) || publicationTime(meta['dc.date.issued']);
  const publishedAt = host === 'ctvnews.ca'
    ? ctvPublishedTime(visible)
    : (host === 'pm.gc.ca' && (issued || markedArticleDate(region))) ||
      publicationTime(schema.datePublished) || publicationTime(meta['article:published_time']) ||
      publicationTime(meta.datepublished) || publicationTime(meta['schema:datepublished']) || issued || markedArticleDate(region);
  // An article may have been rewritten after the map snapshot. Preserve its
  // latest declared editorial update. Site maintenance dates do not date a story.
  const updatedAt = [publicationTime(schema.dateModified),publicationTime(meta['article:modified_time']),
    article && markedArticleDate(article,'datemodified'),host === 'ctvnews.ca' && ctvUpdatedTime(visible)]
    .filter(Boolean).sort().at(-1);
  // Some announcements display a localized date in the byline with no machine
  // timestamp. Keep the printed date as evidence; never infer an ISO timestamp.
  let displayedDate;
  if (!publishedAt && heading) {
    const introduction = visible.slice(heading.index + heading[0].length, heading.index + heading[0].length + 6000);
    const leadText = plainFeedText(introduction.replace(/<[^>]*>/g, ' ')).slice(0, 1200);
    displayedDate = /[•·|]\s*([\p{L}\p{M}\d, .\/-]{4,45}?\b(?:19|20)\d{2})\s*[•·|]\s*\d+\s*min(?:ute)?s?\b/iu.exec(leadText)?.[1]?.trim();
  }
  // A publisher's own deck often identifies the event while its body opens in
  // the middle of an update. Only use a deck after verifying the article body.
  const summary = plainFeedText(typeof schema.description === 'string' && schema.description || meta['og:description'] || '');
  const usableSummary = summary.length >= 25 && summary.length <= 450 && !/(?:…|\.{3})$/u.test(summary) &&
    summary !== title && !body.includes(summary) && !restricted.test(summary) && !paywall.test(summary);
  const prefix = [displayedDate && 'Byline: '+displayedDate+'.',usableSummary && summary].filter(Boolean).join(' ');
  const excerpt = (prefix ? prefix+'\n\n' : '') + articleExcerpt(body,topic,1600-(prefix ? prefix.length+2 : 0));
  const relatedLinks = publisherLinks(markup,url,topic);
  return { url, title, publishedAt, ...(updatedAt && {updatedAt}), excerpt:excerpt.trim(), ...(relatedLinks.length && {relatedLinks}) };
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
export async function readAskPages(leads, { signal, fetchImpl = fetchPublicPage, topic = '', observedAt, acceptPage } = {}) {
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
      return readPage(url, fetchImpl, attempt, topic,(html,finalUrl)=>extractPage(html,finalUrl,topic,observedAt)).catch(() => null);
    }));
    for (const result of batch) {
      if (!result || (acceptPage && !acceptPage(result))) continue;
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
