import test from 'node:test';
import assert from 'node:assert/strict';
import { readAskPages } from '../server/ask-read-pages.mjs';

const url = 'https://www.cbc.ca/news/sample';
const body = 'The city will open its new library on Saturday. The mayor and the chief librarian confirmed the opening date during a public meeting on Monday.';
const article = '<title>The library opens</title><article><p>' + body + '</p></article>';
const page = html => new Response(html, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });

test('reads the publisher HTML, cleans its paragraphs and uses its explicit publication time', async () => {
  const leads = [{url, title:'A misleading title', excerpt:'An invented account'}];
  const fetchImpl = async (target, options) => {
    assert.equal(target, url);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, {Accept:'text/html'});
    return page('<meta content="2026-12-05T17:00:00-05:00" property="article:published_time">' +
      article.replace('<p>', '<nav><p>This menu is not evidence.</p></nav><p>'));
  };
  assert.deepEqual(await readAskPages(leads, {fetchImpl}), [
    {url, title:'The library opens', publishedAt:'2026-12-05T22:00:00.000Z', excerpt:body}
  ]);
});

test('uses publisher article JSON-LD, keeps a date-only value and ignores unrelated schema entries', async () => {
  const ld = {'@graph':[{'@type':'Organization',datePublished:'2025-01-01'}, {
    '@type':['NewsArticle'],headline:'Élections &amp; logement',articleBody:body,datePublished:'2026-12-05'
  }]};
  const html = '<script type="application/ld+json">' + JSON.stringify(ld) + '</script>';
  const [result] = await readAskPages([{url}], {fetchImpl:async () => page(html)});
  assert.deepEqual(result, {url, title:'Élections & logement', publishedAt:'2026-12-05', excerpt:body});
});

test('CTV publication matches the original Published field used by replay', async () => {
  const lead = {url:'https://www.ctvnews.ca/canada/article/library-opens/'};
  const html = '<meta property="article:published_time" content="2026-12-08T15:00:00Z">' + article;
  const published = '<p class="b-date-custom__date-item">Published: <time datetime="2026-12-06T13:00:00Z">December 6</time></p>';
  const [original] = await readAskPages([lead], {fetchImpl:async () => page(html + published)});
  assert.equal(original.publishedAt, '2026-12-06T13:00:00.000Z');
  const [uncertain] = await readAskPages([lead], {fetchImpl:async () => page(html)});
  assert.equal(uncertain.publishedAt, null);
});

test('only attempts two distinct allowed destinations and returns the final publisher URL', async () => {
  const calls = [];
  const leads = ['http://cbc.ca/story', 'https://reader@cbc.ca/story', 'https://cbc.ca:444/story',
    'https://cbc.ca.other.example/story', 'https://someone.cbc.ca/story', 'https://127.0.0.1/a',
    url + '#top', url, 'https://www.nbcsports.com/nfl/story', 'https://www.nfl.com/news/third'];
  const fetchImpl = async target => {
    calls.push(target);
    if (target === url) return Response.redirect('https://ici.radio-canada.ca/story', 301);
    return page(article);
  };
  const results = await readAskPages(leads.map(url => ({url})), {fetchImpl});
  assert.equal(calls.length, 3);
  assert.deepEqual(results.map(r => r.url), ['https://ici.radio-canada.ca/story','https://www.nbcsports.com/nfl/story']);
  assert.equal(results[0].publishedAt, null);
});

test('refuses disallowed redirected destinations and ends redirect loops', async () => {
  for (const location of ['https://bad.example/article', 'https://user@www.nfl.com/path',
    'http://www.nfl.com/path', 'https://cbc.ca:8443/path', '', '/loop']) {
    const calls = [];
    const results = await readAskPages([{url}], {fetchImpl:async target => {
      calls.push(target);
      return new Response(null, {status:302, headers:{location}});
    }});
    assert.equal(calls.length, location === '/loop' ? 3 : 1);
    assert.deepEqual(results, []);
  }
});

test('challenge pages, metadata-only pages, paywalls, generic lists and wrong content types provide no evidence', async () => {
  const invalid = [
    page(article.replace('The library opens','Just a moment...')),
    page(article.replace('<article>', '<article><p>Subscribe to continue reading.</p>')),
    page('<title>Headlines</title><meta name="description" content="' + body + '">'),
    page('<title>Library</title><article><p>New opening.</p></article>'),
    page('<title>Daily news</title><main><p>' + body + '</p></main>'),
    page('<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script>' + article),
    new Response(article, {headers:{'Content-Type':'application/json'}})
  ];
  for (const value of invalid) {
    assert.deepEqual(await readAskPages([{url}], {fetchImpl:async () => value}), []);
  }
});

test('limits the response prefix and cancels unfinished downloads', async () => {
  let cancelled = false;
  const bytes = new TextEncoder().encode(' '.repeat(768 * 1024) + article);
  const stream = new ReadableStream({start(c) { c.enqueue(bytes); }, cancel() { cancelled = true; }});
  assert.deepEqual(await readAskPages([{url}], {fetchImpl:async () =>
    new Response(stream, {headers:{'Content-Type':'text/html'}})}), []);
  assert.equal(cancelled, true);
});

test('returns the relevant passage in a long article that covers several events', async () => {
  const news = '<title>Local roundup</title><article><p>' + 'Other community updates. '.repeat(100) +
    '</p><p>The Riverside Library opened its new reading room on Sunday.</p></article>';
  const [result] = await readAskPages([{url}], {topic:'riverside library',fetchImpl:async () => page(news)});
  assert.match(result.excerpt,/Riverside Library opened/);
});

test('honors the enclosing request cancellation and isolates an unavailable publisher', async () => {
  const controller = new AbortController();
  controller.abort();
  let requests = 0;
  assert.deepEqual(await readAskPages([{url}], {signal:controller.signal,fetchImpl:async () => { requests++; }}), []);
  assert.equal(requests, 0);
  const found = await readAskPages([{url}, {url:'https://www.nasa.gov/article'}], {fetchImpl:async target => {
    if (target === url) throw new Error('unavailable');
    return page(article);
  }});
  assert.equal(found.length, 1);
  assert.equal(found[0].url, 'https://www.nasa.gov/article');
});
