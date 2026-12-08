import test from 'node:test';
import assert from 'node:assert/strict';
import { readAskPages, readPublisherContext } from '../server/ask-read-pages.mjs';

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

test('keeps the latest declared news edit separately from publication and ignores site maintenance dates',async()=>{
  const publishedAt = '2026-12-07T23:20:56.000Z';
  const meta = '<meta property="article:published_time" content="' + publishedAt + '">';
  const schema = dateModified=>'<script type="application/ld+json">'+JSON.stringify({
    '@graph':[{'@type':'WebSite',dateModified:'2026-12-10'},{'@type':'NewsArticle',dateModified}]
  })+'</script>';
  const maintenance = '<meta name="dcterms.modified" content="2026-12-12">' +
    '<footer><span itemprop="dateModified">December 13, 2026</span></footer>';
  for (const [markup,expected] of [
    [schema('2026-12-07T17:46:38-07:00')+article,'2026-12-08T00:46:38.000Z'],
    [schema('2026-12-07T16:20:56-07:00')+'<meta property="article:modified_time" content="2026-12-07T20:23:27-05:00">'+article,'2026-12-08T01:23:27.000Z'],
    [article.replace('<article>','<article><time itemprop="dateModified">December 7, 2026</time>'),'2026-12-07'],
    [article+maintenance,undefined]
  ]) {
    const [result]=await readAskPages([{url}],{fetchImpl:async()=>page(meta+markup)});
    assert.equal(result.publishedAt,publishedAt);
    assert.equal(result.updatedAt,expected);
    assert.equal(result.excerpt,body);
  }
  const ctv='https://www.ctvnews.ca/vancouver/article/skytrain-service/';
  const byline='<p class="b-date-custom__date-item">Updated: <time datetime="2026-12-07T17:46:38-07:00">5:46 p.m.</time></p>';
  const [ctvResult]=await readAskPages([{url:ctv}],{fetchImpl:async()=>page(article+byline)});
  assert.equal(ctvResult.updatedAt,'2026-12-08T00:46:38.000Z');
});

test('uses the PMO release day for a dated announcement, without conflating later edits or scheduled visits', async () => {
  const lead = {url:'https://www.pm.gc.ca/en/news/news-releases/2026/12/04/official-visit'};
  const markup = '<title>Official visit announced</title><article>' +
    '<div class="field-content Itineraries-news-article-date"><div class="field field--name-field-date-released field--item">' +
    '<time datetime="2026-12-04T15:00:00Z">December 4, 2026</time></div></div>' +
    '<p>The prime minister announced today that the delegation will visit Toronto on December 11 and then continue to Ottawa on December 12 for meetings with Canadian officials.</p>' +
    '<time datetime="2026-12-07">Updated December 7, 2026</time></article>';
  const meta = '<meta property="article:published_time" content="Fri, 12/04/2026 - 07:18">' +
    '<meta name="dcterms.issued" title="W3CDTF" content="2026-12-04">' +
    '<meta name="dcterms.modified" title="W3CDTF" content="2026-12-07">';
  for (const html of [meta+markup,markup,meta+markup.replace('field--name-field-date-released','other'),
    markup.replace('December 4, 2026','4 décembre 2026').replace('datetime="2026-12-04T15:00:00Z"','')]) {
    const [result] = await readAskPages([lead],{fetchImpl:async()=>page(html)});
    assert.equal(result.publishedAt,'2026-12-04');
    assert.match(result.excerpt,/announced today/);
  }
});

test('uses a marked publication date in article markup and ignores unrelated visible dates',async()=>{
  for (const [field,expected] of [
    ['<span property="schema:datePublished" content="2026-12-04T08:00:00-05:00">Published</span>','2026-12-04T13:00:00.000Z'],
    ['<span itemprop="datePublished">December 4, 2026</span>','2026-12-04'],
    ['<span itemprop="datePublished">February 31, 2026</span>',null],
    ['<span itemprop="dateModified">December 7, 2026</span><time datetime="2026-12-11">December 11, 2026</time>',null]
  ]) {
    const html = article.replace('<article>','<article>'+field);
    const [result] = await readAskPages([{url}],{fetchImpl:async()=>page(html)});
    assert.equal(result.publishedAt,expected);
  }
});

test('stops after two distinct readable pages and returns the final publisher URL', async () => {
  const calls = [];
  const leads = ['http://cbc.ca/story', 'https://reader@cbc.ca/story', 'https://cbc.ca:444/story',
    'https://localhost/story', 'https://127.0.0.1/a',
    url + '#top', url, 'https://www.nbcsports.com/nfl/story', 'https://www.nfl.com/news/third'];
  const fetchImpl = async target => {
    calls.push(target);
    if (target === url) return Response.redirect('https://ici.radio-canada.ca/story', 301);
    return page(target.startsWith('https://www.nbcsports.com/') ? article.replaceAll('library','stadium') : article);
  };
  const results = await readAskPages(leads.map(url => ({url})), {fetchImpl});
  assert.equal(calls.length, 3);
  assert.deepEqual(results.map(r => r.url), ['https://ici.radio-canada.ca/story','https://www.nbcsports.com/nfl/story']);
  assert.equal(results[0].publishedAt, null);
});

test('later revisions do not use up the two eligible article slots in a dated search',async()=>{
  const links = ['changed','too-new','original','also-original'].map(id=>({url:'https://local.ca/'+id}));
  const cutoff = '2026-12-06T14:00:00.000Z';
  const pages = await readAskPages(links,{acceptPage:result=>result.publishedAt<=cutoff && (!result.updatedAt || result.updatedAt<=cutoff),
    fetchImpl:async target=>{
      const id = new URL(target).pathname.slice(1);
      return page('<meta property="article:published_time" content="'+(id==='too-new'?'2026-12-07':'2026-12-05')+'">' +
        (id==='changed'?'<meta property="article:modified_time" content="2026-12-07">':'')+
        article.replace(body,body+' Full dispatch '+id+'.'));
    }});
  assert.deepEqual(pages.map(result=>result.url),links.slice(2).map(link=>link.url));
});

test('reads dated individual live dispatches while excluding a rolling page’s eventual outcome',async()=>{
  const cutoff = '2026-12-06T19:30:00Z';
  const entry = (id,datePublished,headline,articleBody,extra={})=>({
    '@type':'BlogPosting','@id':'#'+id,datePublished,headline,articleBody,...extra});
  const live = {'@type':'LiveBlogPosting',headline:'The transport strike has ended',coverageStartTime:'2026-12-06T10:00:00Z',datePublished:'2026-12-07T21:00:00Z',
    dateModified:'2026-12-07T21:00:00Z',description:'Trains are back to their normal schedules.',
    liveBlogUpdate:[{'@id':'#vote'},entry('latest','2026-12-06T19:24:00Z','Negotiations continue',
      'Union delegates are still considering the offer.'),entry('post','2026-12-06T19:50:00Z','Settlement reached',
      'All parties have reached a settlement.'),entry('edited','2026-12-06T19:25:00Z','Strike suspended',
      'A late correction adds the union’s decision.',{dateModified:'2026-12-07T20:30:00Z'}),
    entry('ambiguous','2026-12-06','Trains restart','All trains have restarted with no verified hour.')]};
  const vote = entry('vote','2026-12-06T14:10:00-05:00','Transit union meeting begins',
    'Transit union delegates have begun voting on whether to accept a new contract.');
  const html = '<title>Trains restart after agreement</title><meta property="og:description" content="The strike is over.">'+
    '<script type="application/ld+json">'+JSON.stringify({'@graph':[{...live,'@type':'NewsArticle'},vote,live]})+'</script>'+
    '<article><p>A settlement has restored rail services after midnight.</p></article>';
  const [result] = await readAskPages([{url}],{observedAt:cutoff,topic:'transit union',fetchImpl:async()=>page(html)});
  assert.equal(result.title,'Transit union meeting begins');
  assert.equal(result.publishedAt,'2026-12-06T19:10:00.000Z');
  assert.equal(result.updatedAt,'2026-12-06T19:24:00.000Z');
  assert.match(result.excerpt,/begun voting/);
  assert.match(result.excerpt,/still considering/);
  assert.ok(result.excerpt.length<=1600);
  assert.doesNotMatch(JSON.stringify(result),/settlement|ended|restart|suspended|correction|normal schedules|midnight/iu);
  assert.deepEqual(await readAskPages([{url}],{observedAt:'2026-12-06T19:00:00Z',topic:'transit union',fetchImpl:async()=>page(html)}),[]);
});

test('a live entry requires a dated accessible body, including when a later revision or the page is gated',async()=>{
  const cutoff = '2026-12-06T19:30:00Z';
  const valid = {datePublished:'2026-12-06T19:00:00Z',headline:'City hall hearing opens',articleBody:body};
  const render = (update,extra,visible='')=>'<script type="application/ld+json">'+
    JSON.stringify({'@type':'LiveBlogPosting',headline:'Final result',liveBlogUpdate:update,...extra})+'</script>'+visible;
  for (const markup of [render({...valid,articleBody:''}),render({...valid,isAccessibleForFree:false}),
    render({...valid,dateModified:'2026-12-06'}),render({...valid,dateModified:'2026-12-06T20:00:00Z'}),
    render({...valid,datePublished:'2026-12-06T18:00:00'}),render(valid,{hasPart:{isAccessibleForFree:false}}),
    render(valid,{},'<div>Subscribe to continue reading.</div>')]) {
    assert.deepEqual(await readAskPages([{url}],{observedAt:cutoff,fetchImpl:async()=>page(markup)}),[]);
  }
});

test('a liveblog pairs a short update with the preceding report and omits standalone social embeds',async()=>{
  const entry = (time,headline,articleBody)=>({datePublished:'2026-12-06T'+time+'Z',headline,articleBody});
  const updates = [
    entry('19:25:00','Transit union vote: reactions','Exciting scenes! pic.twitter.com/ABC &mdash; Campaign (@campaign) December 6, 2026'),
    entry('19:24:00','More reactions to the transit union vote','<blockquote class="twitter-tweet"><p>An unverified account says the strike is over.</p></blockquote>'),
    entry('19:14:00','Transit union vote count','Officials have counted 24 ballots so far.'),
    entry('19:10:00','Open session','<p>The transit union is voting on a new contract at the Civic Hall.</p><blockquote class="twitter-tweet"><p>Commentary by a delegate.</p></blockquote>')];
  const html='<script type="application/ld+json">'+JSON.stringify({'@type':'LiveBlogPosting',liveBlogUpdate:updates})+'</script>';
  const [result]=await readAskPages([{url}],{topic:'transit union',observedAt:'2026-12-06T19:30:00Z',fetchImpl:async()=>page(html)});
  assert.equal(result.publishedAt,'2026-12-06T19:14:00.000Z');
  assert.match(result.excerpt,/counted 24 ballots/);
  assert.match(result.excerpt,/voting on a new contract/);
  assert.doesNotMatch(result.excerpt,/unverified|scenes|strike is over|Commentary|reactions|pic\.twitter/iu);
});

test('skips duplicate search URLs and tries later leads after a blocked article and mirrored text', async () => {
  const leads = [
    url, url + '?utm_source=x', 'https://news.community.ca/announcement',
    'https://other.community.ca/mirror', 'https://news.sportsnet.ca/update', 'https://unused.community.ca/story'
  ];
  const calls = [];
  let active = 0, peak = 0;
  const results = await readAskPages(leads.map(url => ({url})), {fetchImpl:async target => {
    calls.push(target);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (target === url) return new Response(null,{status:403});
    return page(target.includes('sportsnet') ? article.replaceAll('library','stadium') : article);
  }});
  assert.deepEqual(calls,[leads[0],leads[2],leads[3],leads[4]]);
  assert.equal(peak,2);
  assert.deepEqual(results.map(p => p.url),[leads[2],leads[4]]);
});

test('refuses disallowed redirected destinations and ends redirect loops', async () => {
  for (const location of ['https://127.0.0.1/article', 'https://user@www.nfl.com/path',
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

test('a readable publisher article can supply its event description above a detail-heavy body',async()=>{
  const deck = 'The city council is voting tonight on the future of the Riverside Library.';
  const details = 'On the first four motions, the members voted along party lines. Several amendments took longer because they required each delegate to record a separate vote.';
  const markup = '<title>Minute-by-minute updates</title><meta property="og:description" content="'+deck+'"><article><p>'+details+'</p></article>';
  const [result] = await readAskPages([{url,title:'Unverified search title',excerpt:'Yesterday the library closed.'}],
    {topic:'Riverside Library',fetchImpl:async()=>page(markup)});
  assert.equal(result.excerpt,deck+'\n\n'+details);
  const [duplicate] = await readAskPages([{url}],{fetchImpl:async()=>page(markup.replace(details,deck+' '+details))});
  assert.equal(duplicate.excerpt,deck+' '+details);
  assert.deepEqual(await readAskPages([{url}],{fetchImpl:async()=>page(markup.replace(details,''))}),[]);
});

test('a topic deep in a roundup keeps the preceding complete sentence and an intact publisher lead',async()=>{
  const lead = 'The council met on Monday to review several requests.';
  const before = 'The chair opened the final item for debate.';
  const event = 'Riverside Library will close today for repairs.';
  const filler = 'Members considered requests from each of the surrounding wards. ';
  const news = '<title>Council dispatch</title><article><p>'+lead+' '+filler.repeat(35)+before+' '+event+' '+filler.repeat(25)+'</p></article>';
  const [result] = await readAskPages([{url}],{topic:'Riverside Library',fetchImpl:async()=>page(news)});
  assert.ok(result.excerpt.startsWith(lead));
  assert.ok(result.excerpt.includes(' … '+before+' '+event));
  assert.ok(result.excerpt.endsWith('.') && result.excerpt.length<=1600);
});

test('reads an organizer announcement outside a news site and preserves short event details', async () => {
  const organizer = 'https://news.community.ca/duyuru/kutuphane';
  const title = 'Kütüphanemiz için bir haftalık dayanışma çağrısı';
  const html = '<title>' + title + ' | Yerel Dernek</title><main><h1>' + title + '</h1>' +
    '<time itemprop="datePublished" datetime="2026-10-19">19 Ekim</time>' +
    '<p>Gelecek hafta kütüphanenin açık kalmasını sağlamak için düzenlediğimiz imza kampanyasına katılın.</p>' +
    '<p>Belediye toplantısından önce mahalle sakinlerini bu konuda çevrimiçi bir tartışmaya davet ediyoruz.</p>' +
    '<ul><li>Tarih: 21 Ekim</li><li>Etiket: <strong>#Kütüphanemiz</strong></li></ul></main>';
  const [result] = await readAskPages([{url:organizer}], {topic:'#Kütüphanemiz',fetchImpl:async target => {
    assert.equal(target,organizer);
    return page(html);
  }});
  assert.equal(result.title,title);
  assert.equal(result.publishedAt,'2026-10-19');
  assert.match(result.excerpt,/mahalle sakinlerini/);
  assert.match(result.excerpt,/Tarih: 21 Ekim Etiket: #Kütüphanemiz/);
  const localized = html.replace(/<time.*?<\/time>/,'<div>By the organizers • <span>Ekim 19, 2026</span> • 2 min read</div>');
  const [printed] = await readAskPages([{url:organizer}], {fetchImpl:async () => page(localized)});
  assert.equal(printed.publishedAt,null);
  assert.match(printed.excerpt,/Ekim 19, 2026/);
});

test('generic pages cannot pass standalone article detection with linked teasers', async () => {
  const html = '<main><title>Regional updates</title><h1>Regional updates</h1>' +
    '<p><a href="/teaser1">' + body + '</a></p><p><a href="/teaser2">' + body + '</a></p></main>';
  assert.deepEqual(await readAskPages([{url}], {fetchImpl:async () => page(html)}), []);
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

test('opens a campaign purpose page and the latest relevant article linked by the publisher’s news index', async () => {
  const site = 'https://news.civic2030.ca', old = site+'/reports/october-march';
  const html = article + '<aside><a href="/events/teaser">Civic2030 off-topic teaser in navigation</a></aside>' +
    '<footer><a href="/News?utm_source=notice">Back to news</a><a href="/support-us">Support us</a>' +
    '<a href="//other.ca/news">Outside newsroom</a></footer>';
  const calls = [];
  const pages = {
    [old]:html, [site+'/News']:'<main><a href="/reports/other">Other community reporting today</a>' +
      '<a href="/reports/meeting">Civic2030 delegation asks for a meeting</a>' +
      '<a href="/reports/march">Civic2030 march held earlier this year</a></main>',
    [site+'/support-us']:article.replaceAll('library','advocacy campaign'),
    [site+'/reports/meeting']:article.replaceAll('library','town council meeting')
  };
  const opts = {topic:'#ExtendCivic2030',fetchImpl:async href=>{
    calls.push(href);
    assert.ok(pages[href],href);
    return page(pages[href]);
  }};
  const earlier = await readAskPages([{url:old}],opts);
  const extra = await readPublisherContext(earlier,opts);
  assert.deepEqual(extra.map(p=>p.url),[site+'/reports/meeting',site+'/support-us']);
  assert.deepEqual(calls,[old,site+'/News',site+'/support-us',site+'/reports/meeting']);
  assert.ok(extra.every(p=>p.excerpt.length >= 120));
});

test('caps publisher traversal including redirects and declines off-site or user-generated links',async()=>{
  const root = 'https://civic.ca', olds = root+'/announcements/week1';
  const links = ['//evilcivic.ca/article','//civic.ca.example.net/news','/forum/civic-hall-announcement',
    '/search?q=subject','/account/logout','/news','/about-us','/story/missing','/story/old'];
  const html = article + links.map(href=>'<a href="'+href+'">Civic hall announcement</a>').join('');
  const seen = [];
  const opts = {topic:'Civic hall',fetchImpl:async href=>{
    seen.push(href);
    if (href===olds) return page(html);
    if (href.endsWith('/news')) return Response.redirect(root+'/updates');
    if (href.endsWith('/about-us')) return Response.redirect('https://unrelated.ca/support-us');
    if (href.endsWith('/updates')) return page('<a href="/reports/latest">Civic hall meets today</a>');
    return new Response(null,{status:404});
  }};
  const current = await readAskPages([{url:olds}],opts);
  seen.length = 0;
  assert.deepEqual(await readPublisherContext(current,opts),[]);
  assert.equal(seen.length,4);
  assert.ok(seen.every(url=>url.startsWith(root+'/')));
  assert.ok(seen.includes(root+'/reports/latest'));
});
