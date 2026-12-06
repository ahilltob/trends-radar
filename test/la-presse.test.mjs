import test from 'node:test';
import assert from 'node:assert/strict';
import { NEWS_OUTLETS, parseHeadlines } from '../server/news.mjs';

const outlet = NEWS_OUTLETS.find(o => o.id === 'la-presse');
const link = 'https://www.lapresse.ca/actualites/2026-12-05/exemple.php?utm_source=rss&utm_medium=fil';
const xml = credits => `<rss><channel><item>
  <title><![CDATA[Une nouvelle à Québec]]></title>
  <link>${link.replace('&', '&amp;')}</link><guid isPermaLink="false">abc123</guid>
  <pubDate>Sat, 05 Dec 2026 13:06:55 -0500</pubDate>
  ${credits}
</item></channel></rss>`;

test('La Presse keeps the RSS title, publication time, link and all credited journalists and partners', () => {
  const credits = '<dc:creator>Élise Roy</dc:creator><dc:creator>Jean Martin</dc:creator>' +
    '<dc:source><![CDATA[La Presse Canadienne]]></dc:source>';
  assert.deepEqual(parseHeadlines(xml(credits), outlet), [{outletId:'la-presse',
    title:'Une nouvelle à Québec', url:link, publishedAt:'2026-12-05T18:06:55.000Z',
    author:'Élise Roy · Jean Martin · La Presse Canadienne'}]);
});

test('La Presse credits a named wire service even if its reporter is absent', () => {
  for (const [credits, expected] of [
    ['<dc:creator/><dc:source>Agence France-Presse</dc:source>', 'Agence France-Presse'],
    ['<dc:creator>Élise Roy</dc:creator><dc:source>La Presse</dc:source>', 'Élise Roy'],
    ['<dc:creator>Reuters</dc:creator><dc:source>Reuters</dc:source>', 'Reuters'],
    ['<dc:creator/><dc:source/>', null]
  ]) {
    assert.equal(parseHeadlines(xml(credits), outlet)[0].author, expected);
  }
});
