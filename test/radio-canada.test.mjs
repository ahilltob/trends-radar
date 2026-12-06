import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRadioCanadaSitemap } from '../server/radio-canada.mjs';

const outlet = {id:'radio-canada', name:'Radio-Canada', hosts:['ici.radio-canada.ca']};
const header = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">';
const url = 'https://ici.radio-canada.ca/article/info/2305270/exemple';
const date = '2026-12-05T11:36:57-05:00';
const entry = (href, original=date) => '<url><loc>'+href+'</loc><lastmod>2026-12-05T19:35:23.899Z</lastmod>'+
  '<news:news><news:publication><news:name>Radio-Canada.ca</news:name><news:language>fr</news:language></news:publication>'+
  '<news:publication_date>'+original+'</news:publication_date><news:title>Québec &amp; Ottawa</news:title></news:news></url>';

test('Radio-Canada uses the original publication of an edited French-language article', () => {
  const valid = entry(url).replace('</news:news>', '<loc>https://example.org/fake</loc></news:news>');
  const sitemap = header + valid + entry(url+'#fragment') + entry(url+'-date-only','2026-12-05') +
    entry(url.replace('ici.radio-canada.ca','ici.radio-canada.ca.example')) +
    entry(url.replace('/article/info/', '/ohdio/')) +
    '<url><loc>'+url+'-undated</loc><lastmod>'+date+'</lastmod><news:news><news:title>Sans heure</news:title></news:news></url></urlset>';
  assert.deepEqual(parseRadioCanadaSitemap(sitemap, outlet), [
    {outletId:'radio-canada', url, title:'Québec & Ottawa', publishedAt:'2026-12-05T16:36:57.000Z', author:null}
  ]);
  assert.throws(() => parseRadioCanadaSitemap('<rss><channel/></rss>', outlet), /invalid news sitemap/);
  assert.throws(() => parseRadioCanadaSitemap(header+'<url></urlset>', outlet), /invalid news sitemap/);
});

test('Radio-Canada keeps the 100 latest publications even when the sitemap order differs', () => {
  const entries = Array.from({length:105}, (_,i) => entry(url+i,new Date(Date.UTC(2026,11,5,0,i)).toISOString()));
  const rows = parseRadioCanadaSitemap(header+entries.join('')+'</urlset>', outlet);
  assert.equal(rows.length,100);
  assert.equal(rows[0].url,url+'104');
  assert.equal(rows.at(-1).url,url+'5');
});
