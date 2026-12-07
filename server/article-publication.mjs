// CTV's RSS timestamp, Open Graph and JSON-LD can all move after an edit.
// The article's visible Published field preserves the original timestamp.
const prefixLimit = 256 * 1024;
const inspectInterval = 8 * 1024;

export function ctvPublishedTime(html) {
  const visible = html.replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)|<!--[\s\S]*?(?:-->|$)/gi, '');
  const dates = /<p\b([^<>]*)>\s*Published:\s*(?:(?:&nbsp;|&#160;|&#xa0;)\s*)*<time\b([^<>]*)>/gi;
  for (const [, paragraph, time] of visible.matchAll(dates)) {
    const classes = /\sclass\s*=\s*(["'])(.*?)\1/i.exec(paragraph)?.[2].split(/\s+/);
    if (!classes?.includes('b-date-custom__date-item')) continue;
    const iso = /\sdatetime\s*=\s*(["'])([^"']+)\1/i.exec(time)?.[2];
    if (!iso || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(iso)) continue;
    const instant = Date.parse(iso);
    if (Number.isFinite(instant)) return new Date(instant).toISOString();
  }
  return null;
}

async function readPublication(article, fetchImpl, signal) {
  let reader;
  try {
    const url = new URL(article.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['www.ctvnews.ca', 'ctvnews.ca'].includes(url.hostname) || !url.pathname.includes('/article/')) return null;
    const timeout = AbortSignal.timeout(4000);
    const response = await fetchImpl(url.href, {headers:{Accept:'text/html'}, redirect:'error',
      signal:signal ? AbortSignal.any([signal, timeout]) : timeout});
    reader = response.body?.getReader();
    if (!response.ok || !reader || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) return null;

    let bytes = 0, nextCheck = 0, html = '';
    const decoder = new TextDecoder();
    while (bytes < prefixLimit) {
      const {value, done} = await reader.read();
      if (done) return ctvPublishedTime(html + decoder.decode());
      const chunk = value.subarray(0, prefixLimit - bytes);
      bytes += chunk.byteLength;
      html += decoder.decode(chunk, {stream:true});
      if (bytes >= nextCheck || bytes === prefixLimit) {
        const at = ctvPublishedTime(html);
        if (at) return at;
        nextCheck = bytes + inspectInterval;
      }
    }
  } catch {
    // A page may be unavailable or have another template. Leave the replay pin unset.
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  return null;
}

export async function resolveArticlePublications(headlines, fetchImpl = fetch, signal) {
  const rows = headlines.map(row => ({...row, publishedAt:null}));
  let next = 0;
  async function worker() {
    while (next < rows.length && !signal?.aborted) {
      const article = rows[next++];
      article.publishedAt = await readPublication(article, fetchImpl, signal);
    }
  }
  await Promise.all(Array.from({length:Math.min(4, rows.length)}, worker));
  return rows;
}
