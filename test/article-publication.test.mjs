import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveArticlePublications } from '../server/article-publication.mjs';

const article = n => ({outletId:'ctv-news', title:'Example ' + n,
  url:'https://www.ctvnews.ca/canada/article/example-' + n + '/', publishedAt:'2026-12-06T06:34:42.000Z'});
const dateField = (label, iso) => '<p class="b-date-custom__date-item">' + label +
  ':<!-- -->&nbsp;<time dateTime="' + iso + '">December 5</time></p>';
const page = content => new Response(content, {headers:{'content-type':'text/html; charset=utf-8'}});

test('CTV replay uses the visible Published field and ignores updates in the RSS and article head', async () => {
  const original = '2026-12-06T01:03:15.363Z';
  const updated = '2026-12-06T02:34:42.961Z';
  const html = '<meta property="article:published_time" content="' + updated + '">' +
    '<script type="application/ld+json">{"@type":"NewsArticle","datePublished":"' + updated + '"}</script>' +
    dateField('Updated', updated) + dateField('Published', original);
  const input = article(1);
  const [result] = await resolveArticlePublications([input], async (url, options) => {
    assert.equal(url, input.url);
    assert.equal(options.redirect, 'error');
    return page(html);
  });
  assert.deepEqual(result, {...input, publishedAt:original});
  assert.equal(input.publishedAt, '2026-12-06T06:34:42.000Z');
});

test('a missing or invalid visible CTV timestamp leaves the replay marker unset', async () => {
  const later = '2026-12-06T02:34:42.961Z';
  const fake = dateField('Published', later);
  const pages = [
    '<!--' + fake.replace('<!-- -->', '') + '-->' +
      '<script>' + fake + '</script><template>' + fake + '</template>' +
      '<p>Published: <time datetime="' + later + '">Other item</time></p>' + dateField('Updated', later),
    dateField('Published', '2026-12-05'),
    dateField('Published', 'undated'),
    ' '.repeat(256 * 1024) + fake
  ];
  const results = await resolveArticlePublications(pages.map((_, i) => article(i)), async url => {
    const index = Number(url.match(/example-(\d+)/)[1]);
    return page(pages[index]);
  });
  assert.deepEqual(results.map(row => row.publishedAt), pages.map(() => null));
});

test('CTV declines foreign URLs and failed responses; a failed lookup leaves the other stories intact', async () => {
  const original = '2026-12-05T08:07:03.135-05:00';
  const wrong = ['https://ctvnews.ca.evil.test/article/foo', 'http://ctvnews.ca/article/foo',
    'https://reader@www.ctvnews.ca/article/foo', 'https://www.ctvnews.ca:8888/article/foo',
    'https://www.ctvnews.ca/about-us/'].map(url => ({...article(1), url}));
  const urls = [];
  const inputs = [...wrong, article(2), article(3), article(4), article(5)];
  const results = await resolveArticlePublications(inputs, async (url) => {
    urls.push(url);
    if (url === article(2).url) return new Response('failure', {status:503});
    if (url === article(3).url) throw new Error('timed out');
    if (url === article(4).url) return Response.json({html:dateField('Published', original)});
    return page(dateField('Published', original));
  });
  assert.equal(urls.length, 4);
  assert.deepEqual(results.map(row => row.url), inputs.map(row => row.url));
  assert.ok(results.slice(0, -1).every(row => row.publishedAt === null));
  assert.equal(results.at(-1).publishedAt, '2026-12-05T13:07:03.135Z');
});

test('CTV stops reading once it finds Published and caps concurrent lookups', async () => {
  let active = 0, peak = 0, canceled = 0;
  const chunk = new TextEncoder().encode(dateField('Published', '2026-12-05T17:37:28.968Z'));
  const rows = Array.from({length:11}, (_, i) => article(i));
  const results = await resolveArticlePublications(rows, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    return page(new ReadableStream({start(controller){controller.enqueue(chunk);}, cancel(){canceled++; active--;}}));
  });
  assert.equal(peak, 4);
  assert.equal(canceled, rows.length);
  assert.equal(results.length, rows.length);
  assert.ok(results.every(row => row.publishedAt === '2026-12-05T17:37:28.968Z'));
});
