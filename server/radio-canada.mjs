import { decodeXml, readRss } from './rss.mjs';

// The RSS pubDate can move when a story is edited. The newsroom's Google
// News sitemap supplies the original publication time alongside lastmod.
export function parseRadioCanadaSitemap(xml, outlet) {
  const articles = new Map();
  readRss(xml, {
    newsSitemap:true, maxChars:3_000_000,
    fields:{loc:'link', 'news:title':'title', 'news:publication_date':'publishedAt'},
    malformed:() => new Error(outlet.name + ' returned an invalid news sitemap.'),
    onItem(item) {
      if (!item.title || !item.link || !/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(item.publishedAt ?? '')) return;
      const published = Date.parse(item.publishedAt);
      const title = decodeXml(item.title).replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
      if (!Number.isFinite(published) || !title || title.length > 600) return;
      let url;
      try { url = new URL(item.link); } catch { return; }
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !outlet.hosts.includes(url.hostname) ||
          !/^\/article\/(?:info|sports|autochtones)\/(?:recit\/)?\d+\/[^/]+\/?$/.test(url.pathname)) return;
      url.hash = '';
      if (url.href.length > 2048 || articles.has(url.href)) return;
      articles.set(url.href, {outletId:outlet.id, title, url:url.href, publishedAt:new Date(published).toISOString(), author:null});
    }
  });
  return [...articles.values()].sort((a,b) => b.publishedAt.localeCompare(a.publishedAt) || a.url.localeCompare(b.url)).slice(0,100);
}
