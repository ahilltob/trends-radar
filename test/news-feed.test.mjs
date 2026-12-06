import test from 'node:test';
import assert from 'node:assert/strict';
import { NEWS_OUTLETS, fetchHeadlines, parseHeadlines } from '../server/news.mjs';
import { headlineMatchesTopic, indexHeadlineTopics } from '../public/headline-match.mjs';

const outlets = Object.fromEntries(NEWS_OUTLETS.map(outlet => [outlet.id, outlet]));
const { 'conversation-ca':conversation, stateline, 'abc-news':abc } = outlets;
const rss = items => '<rss><channel>' + items.join('') + '</channel></rss>';
const item = (title, url, extras = '') => '<item><title>' + title + '</title><link>' + url + '</link>' + extras + '</item>';
const time = 'Fri, 04 Dec 2026 03:00:47 -0500';

test('RSS keeps publisher dates and bylines, deduplicates articles and ignores nested media titles', () => {
  const extra = '<dc:creator>River &amp; Stone</dc:creator><pubDate>' + time + '</pubDate>' +
    '<media:group><title>Other title</title><link>https://stateline.org/trailer</link></media:group>';
  const rows = parseHeadlines(rss([
    item('<![CDATA[The province’s <i>new</i> title &amp; ratings]]>', 'https://stateline.org/article?utm_source=rss#top', extra),
    item('Duplicate', 'https://stateline.org/article'),
    item('Missing exact date', 'https://stateline.org/other?id=4', '<pubDate>2026-12-02</pubDate>'),
    item('Wrong host', 'https://stateline.org.example.com/path'),
    item('Wrong credentials', 'https://reader@stateline.org/archive'),
    item('Wrong scheme', 'javascript:alert(1)')
  ]), stateline);
  assert.deepEqual(rows, [
    { outletId:'stateline', title:'The province’s new title & ratings', url:'https://stateline.org/article',
      publishedAt:'2026-12-04T08:00:47.000Z', author:'River & Stone' },
    { outletId:'stateline', title:'Missing exact date', url:'https://stateline.org/other?id=4', publishedAt:null, author:null }
  ]);
  const supplied = 'https://abcnews.go.com/US/story?id=123&amp;utm_source=rss';
  assert.equal(parseHeadlines(rss([item('A headline', supplied)]), abc)[0].url, supplied.replace('&amp;', '&'));
});

test('TechCrunch keeps its supplied article link and credits the RSS byline', () => {
  const url = 'https://techcrunch.com/2026/12/05/story/?utm_source=rss&ref=rss#details';
  const row = parseHeadlines(rss([item('A tech story', url.replace('&', '&amp;'),
    '<dc:creator><![CDATA[River Stone]]></dc:creator><pubDate>Sat, 05 Dec 2026 20:22:40 +0000</pubDate>')]), outlets.techcrunch);
  assert.deepEqual(row, [{outletId:'techcrunch', title:'A tech story', url,
    publishedAt:'2026-12-05T20:22:40.000Z', author:'River Stone'}]);
});

test('collects short plain-text RSS descriptions and Atom summaries, ignoring article bodies', () => {
  const url = 'https://stateline.org/a';
  const rows = parseHeadlines(rss([
    item('Postal workers walk out', url, '<description><![CDATA[<p>Canada Post</p><p>workers &amp; families</p><style>not evidence</style>]]></description>' +
      '<content:encoded>A full article</content:encoded><media:group><description>Unrelated</description></media:group>'),
    item('No extra evidence', url+'2', '<description>No extra evidence</description>'),
    item('Very long summary', url+'3', '<description>'+'🌎'.repeat(601)+'</description>')
  ]), stateline);
  assert.equal(rows[0].summary, 'Canada Post workers & families');
  assert.equal(rows[1].summary, undefined);
  assert.equal(rows[2].summary, '🌎'.repeat(600));
  const atom = '<feed><entry><title>Headline</title><link href="'+url+'"/><summary type="xhtml"><div><p>First.</p><p>Next.</p>'+
    '<script>unrelated</script></div></summary><content>Full article</content></entry></feed>';
  assert.equal(parseHeadlines(atom, stateline)[0].summary, 'First. Next.');
});

test('CBC saves items marked for syndication and parses the publisher’s Eastern timestamp', () => {
  const url = 'https://www.cbc.ca/news/canada/example-9.1234';
  const fields = '<dc:creator>River Stone</dc:creator><pubDate>Sat, 05 Dec 2026 15:01:09 EST</pubDate>';
  const rows = parseHeadlines(rss([
    item('A Canadian story', url+'?cmp=rss', fields+'<dc:rights>Syndication Allowed</dc:rights>'),
    item('Unavailable', url+'5', fields+'<dc:rights>Syndication Denied</dc:rights>'),
    item('No indication', url+'6', fields)
  ]), outlets['cbc-news']);
  assert.deepEqual(rows, [{outletId:'cbc-news', title:'A Canadian story', url,
    publishedAt:'2026-12-05T20:01:09.000Z', author:'River Stone'}]);
});

test('Michigan Advance items keep the publisher byline, publication time and original story link', () => {
  const url = 'https://michiganadvance.com/2026/12/04/example-story/';
  const extra = '<dc:creator><![CDATA[River Stone]]></dc:creator><pubDate>'+time+'</pubDate>';
  const rows = parseHeadlines(rss([item('A Michigan story', url, extra),
    item('From a different website', 'https://elsewhere.example/story', extra)]), outlets['michigan-advance']);
  assert.deepEqual(rows, [{outletId:'michigan-advance', title:'A Michigan story',
    url, publishedAt:'2026-12-04T08:00:47.000Z', author:'River Stone'}]);
});

test('CTV reuses confirmed original timestamps and never substitutes an edit after a page lookup fails', async () => {
  const outlet = outlets['ctv-news'];
  const saved = 'https://www.ctvnews.ca/canada/article/one/';
  const missing = 'https://www.ctvnews.ca/canada/article/two/';
  const original = '2026-12-06T01:03:15.363Z';
  const edited = '<pubDate>Sun, 06 Dec 2026 02:34:42 -0400</pubDate>';
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    return String(url) === outlet.feedUrl
      ? new Response(rss([item('First', saved, edited), item('Second', missing, edited)]))
      : new Response(null, {status:503});
  };
  const rows = await fetchHeadlines(outlet, fetchImpl, async (id, urls) => {
    assert.equal(id, outlet.id);
    assert.deepEqual(urls, [saved, missing]);
    return {[saved]:original};
  });
  assert.deepEqual(calls, [outlet.feedUrl, missing]);
  assert.deepEqual(rows.map(row => row.publishedAt), [original, null]);
});

test('The Energy Mix collects its own reporting from the internal-byline feed', () => {
  const outlet = outlets['energy-mix'];
  assert.equal(outlet.feedUrl, 'https://www.theenergymix.com/tag/byline-internal/feed/');
  const url = 'https://www.theenergymix.com/example-story/';
  const extra = '<dc:creator>River Stone</dc:creator><pubDate>'+time+'</pubDate>';
  const internal = '<category><![CDATA[byline-internal]]></category>';
  const rows = parseHeadlines(rss([
    item('Original reporting', url, extra + internal + '<category>Ontario</category>'),
    item('External byline', url+'external/', extra + '<category><![CDATA[byline-external]]></category>'),
    item('Unmarked story', url+'unknown/', extra),
    item('Nested category', url+'nested/', extra + '<media:group>'+internal+'</media:group>')
  ]), outlet);
  assert.deepEqual(rows, [{outletId:'energy-mix', title:'Original reporting', url,
    publishedAt:'2026-12-04T08:00:47.000Z', author:'River Stone'}]);
});

test('Atom uses per-entry publication, alternate article link, reuse rights and every supplied byline', () => {
  const head = '<feed xmlns="http://www.w3.org/2005/Atom"><updated>2026-12-05T01:22:00Z</updated>';
  const body = '<entry><title>Montréal’s winter</title><published>2026-12-01T12:04:05Z</published>' +
    '<updated>2026-12-04T12:04:05Z</updated><link rel="self" href="https://theconversation.com/feed-item"/>' +
    '<link rel="alternate" type="text/html" href="https://theconversation.com/article-123?utm_source=rss"/>' +
    '<author><name>Marie Roy, Université de Montréal</name><uri>https://example.org/bio</uri></author>' +
    '<author><name>Sam West</name></author><content><title>Nested</title></content>' +
    '<rights>Licensed as Creative Commons – attribution, no derivatives.</rights></entry>';
  const [row] = parseHeadlines(head + body + '</feed>', conversation);
  assert.deepEqual(row, {outletId:'conversation-ca', title:'Montréal’s winter', url:'https://theconversation.com/article-123',
    publishedAt:'2026-12-01T12:04:05.000Z', author:'Marie Roy, Université de Montréal · Sam West'});
  assert.deepEqual(parseHeadlines(head + body.replace(/<rights>.*?<\/rights>/, '') + '</feed>', conversation), []);
  assert.deepEqual(parseHeadlines(head + body.replace('Licensed as Creative Commons', 'Not licensed as Creative Commons') + '</feed>', conversation), []);
});

test('invalid upstream documents and failed HTTP responses are distinguishable from an empty feed', async () => {
  for (const invalid of ['<html>Unavailable</html>', '<rss><channel><item></channel></rss>', '<!DOCTYPE rss><rss><channel/></rss>']) {
    assert.throws(() => parseHeadlines(invalid, abc), /invalid RSS/);
  }
  await assert.rejects(fetchHeadlines(abc, async () => new Response(null, {status:503})), /503/);
  await assert.rejects(fetchHeadlines(abc, async () => new Response('small', {headers:{'Content-Length':'4000000'}})), /unreadable/);
  const result = await fetchHeadlines(abc, async (url, options) => {
    assert.equal(url, abc.feedUrl);
    assert.equal(options.redirect, 'error');
    return new Response('<rss><channel/></rss>');
  });
  assert.deepEqual(result, []);
});

test('matching uses whole contiguous words, meaningful singles and both directions of hashtag spelling', () => {
  const titles = ['Cooper Flagg', 'Flag', 'Northern lights', '#WinterStorm', '#worldcupdraw', 'NASA', 'today',
    'Breaking News', 'Canadian', 'Trump', 'Québec solidaire'];
  const topics = titles.map((title, id) => ({id, title}));
  const match = indexHeadlineTopics(topics);
  assert.deepEqual(match('Cooper Flagg scores, then Cooper Flagg speaks').map(t => t.title), ['Cooper Flagg']);
  assert.deepEqual(match('Canadiens de Montréal et Québec solidaire, avec NASA').map(t => t.title), ['NASA','Québec solidaire']);
  assert.ok(headlineMatchesTopic('Le debat de Quebec solidaire', 'Québec solidaire'));
  assert.deepEqual(match('What the #northernlights and a winter storm mean').map(t => t.title), ['Northern lights','#WinterStorm']);
  assert.deepEqual(match('World Cup draw today').map(t => t.title), ['#worldcupdraw']);
  assert.deepEqual(match('Will higher earnings trump the Canadian dollar?'), []);
  assert.deepEqual(match('U.S. tariff talks with Trump resume').map(t => t.title), ['Trump']);
  assert.deepEqual(match('Today: Breaking News'), []);
  assert.deepEqual(match('Cooper had a different launch from Flagg'), []);
});
