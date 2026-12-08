import { publicPageUrl } from './ask-public-page.mjs';
import { plainFeedText, readRss } from './rss.mjs';

const byteLimit = 128 * 1024;
const intermediaries = /(?:^|\.)(?:bing\.com|msn\.com|news\.google\.com|x\.com|twitter\.com|t\.co|facebook\.com|instagram\.com|threads\.net|reddit\.com|youtube\.com|youtu\.be|bit\.ly|tinyurl\.com)$/iu;

function publisherUrl(link) {
  try {
    const wrapper = new URL(link);
    const bing = ['www.bing.com','bing.com'].includes(wrapper.hostname) && wrapper.pathname === '/news/apiclick.aspx' &&
      ['http:','https:'].includes(wrapper.protocol) && !wrapper.username && !wrapper.password && !wrapper.port;
    const href = publicPageUrl(bing ? wrapper.searchParams.get('url') : link);
    if (!href) return null;
    const page = new URL(href);
    if (intermediaries.test(page.hostname)) return null;
    for (const name of [...page.searchParams.keys()]) {
      if (/^(?:utm_|fbclid$|gclid$)/iu.test(name)) page.searchParams.delete(name);
    }
    return page.href;
  } catch { return null; }
}

// This index supplies candidate publisher URLs. Its titles and publication
// times never replace reading a publisher's page and checking its own dates.
export async function searchNewsLeads({topic, observedAt, signal, fetchImpl = fetch}) {
  const cutoff = Date.parse(observedAt);
  if (typeof topic !== 'string' || !topic.trim() || !Number.isFinite(cutoff) || signal?.aborted) return [];
  const url = new URL('https://www.bing.com/news/search');
  url.search = new URLSearchParams({q:topic.trim().slice(0,200),format:'rss',setlang:'en-us',mkt:'en-us'});
  const deadline = AbortSignal.timeout(3000);
  const stop = signal ? AbortSignal.any([deadline,signal]) : deadline;
  let reader;
  try {
    const response = await fetchImpl(url,{signal:stop,redirect:'error',credentials:'omit',
      headers:{Accept:'application/rss+xml, application/xml, text/xml'}});
    reader = response.body?.getReader();
    if (!response.ok || !reader || Number(response.headers.get('content-length')) > byteLimit) return [];
    const decoder = new TextDecoder();
    let xml = '', size = 0;
    for (;;) {
      stop.throwIfAborted();
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > byteLimit) return [];
      xml += decoder.decode(value,{stream:true});
    }
    const leads = new Map();
    readRss(xml+decoder.decode(),{fields:{title:'title',link:'link',pubDate:'publishedAt'},maxChars:byteLimit,
      malformed:()=>new Error('Invalid news feed'),
      onItem:item=>{
        const href = publisherUrl(item.link);
        const title = plainFeedText(item.title || '').slice(0,280);
        const stamp = item.publishedAt;
        if (!href || !title || !/(?:GMT|UTC|Z|[+\-]\d{2}:?\d{2})$/iu.test(stamp || '')) return;
        const time = Date.parse(stamp);
        if (!Number.isFinite(time) || time > cutoff) return;
        const publishedAt = new Date(time).toISOString();
        if (!leads.has(href) || leads.get(href).publishedAt < publishedAt) leads.set(href,{url:href,title,publishedAt});
      }});
    return [...leads.values()].sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,8);
  } catch { return []; }
  finally { if (reader) void reader.cancel().catch(()=>{}); }
}
