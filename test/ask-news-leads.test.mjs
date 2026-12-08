import test from 'node:test';
import assert from 'node:assert/strict';
import { searchNewsLeads } from '../server/ask-news-leads.mjs';

const observedAt = '2026-12-08T03:00:01.295Z';
const item = (title,link,date='Mon, 07 Dec 2026 20:00:00 GMT') =>
  '<item><title>'+title+'</title><link><![CDATA['+link+']]></link><pubDate>'+date+'</pubDate></item>';
const xml = rows=>'<rss version="2.0"><channel>'+rows.join('')+'</channel></rss>';
const wrap = url=>'http://www.bing.com/news/apiclick.aspx?ref=FexRss&url='+encodeURIComponent(url);
const response = body=>new Response(body,{headers:{'content-type':'application/xml'}});

test('finds original publishers worldwide and uses only dates through the observation',async()=>{
  const topic='A & B #event';
  const result=await searchNewsLeads({topic,observedAt,fetchImpl:async (url,options)=>{
    assert.equal(url.origin,'https://www.bing.com');
    assert.equal(url.searchParams.get('q'),topic);
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    return response(xml([
      item('Older title',wrap('https://press.org/b?utm_source=rss#story')),
      item('A &amp; B',wrap('https://press.org/b'),'Mon, 07 Dec 2026 21:55:00 -0500'),
      item('One earlier article','https://outlet.org/a','2026-12-07T23:00:00Z'),
      item('After cutoff','https://outlet.org/new','Mon, 07 Dec 2026 22:01:00 -0500'),
      item('Unknown date','https://outlet.org/nodate','yesterday'),
      item('Ambiguous zone','https://outlet.org/ambiguous','2026-12-07T14:20:00')
    ]));
  }});
  assert.deepEqual(result,[
    {url:'https://press.org/b',title:'A & B',publishedAt:'2026-12-08T02:55:00.000Z'},
    {url:'https://outlet.org/a',title:'One earlier article',publishedAt:'2026-12-07T23:00:00.000Z'}
  ]);
});

test('omits posts, search intermediaries and unsafe URLs and caps results at eight',async()=>{
  const ignored=[
    wrap('https://m.x.com/name/status/123'), wrap('https://news.google.com/rss/articles/code'),
    wrap('https://www.msn.com/en-ca/syndication'),wrap('http://press.org/old'),
    wrap('https://user:password@press.org/'),wrap('https://127.0.0.1/private'),
    'http://www.bing.com/not-a-wrapper?url=https://press.org/ignored',
    wrap('https://www.bing.com/news/apiclick.aspx?url=https://press.org/nested')
  ].map(url=>item('Ignored',url));
  const entries=Array.from({length:10},(_,i)=>item('Original '+i,'https://press.org/'+i));
  const result=await searchNewsLeads({topic:'clinic',observedAt,fetchImpl:async()=>response(xml([...ignored,...entries]))});
  assert.equal(result.length,8);
  assert.ok(result.every(row=>row.title.startsWith('Original')));
});

test('unavailable, malformed and oversized feeds return no leads',async()=>{
  for (const fetchImpl of [
    async()=>{throw new Error('unreachable');},
    async()=>new Response('Unavailable',{status:503}),
    async()=>response('<rss><channel><item>'),
    async()=>response(xml([item('x'.repeat(130*1024),'https://press.org/a')])),
    async()=>new Response('ignored',{headers:{'content-length':'500000'}})
  ]) {
    assert.deepEqual(await searchNewsLeads({topic:'event',observedAt,fetchImpl}),[]);
  }
  const fetchImpl=()=>assert.fail('no fetch for missing context or cancelled research');
  assert.deepEqual(await searchNewsLeads({topic:'event',observedAt:'',fetchImpl}),[]);
  assert.deepEqual(await searchNewsLeads({topic:'event',observedAt,signal:AbortSignal.abort(),fetchImpl}),[]);
});
