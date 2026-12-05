import assert from 'node:assert/strict';
import test from 'node:test';
import { cityInterestUrl, cityInterestSuggestions } from '../public/explore.mjs';

test('Google and X suggest search terms with their original feed scopes', () => {
  const google = [{topicId:'lights',title:'Northern lights'}];
  const city = [{topicId:'lights',title:'#NorthernLights'},{topicId:'game',title:'#CanadiensEnSérie'}];
  assert.deepEqual(cityInterestSuggestions(google, city, []),[
    {term:'Northern lights',origin:'both'}, {term:'Canadiens En Série',origin:'x'}
  ]);
  assert.deepEqual(cityInterestSuggestions([], [], []),[]);
});

test('an Explore lookup keeps the topic, province and time window together', () => {
  const query = 'Montréal & Québec #hockey';
  const url = new URL(cityInterestUrl('CA-QC', '  ' + query + '  '));
  assert.equal(url.origin + url.pathname, 'https://trends.google.com/trends/explore');
  assert.equal(url.searchParams.get('geo'), 'CA-QC');
  assert.equal(url.searchParams.get('q'), query);
  assert.equal(url.searchParams.get('date'), 'now 7-d');
});

test('a blank topic or unsupported location has no city comparison link', () => {
  for (const geo of ['x-toronto', 'CA', '505', 'US-NY', undefined]) {
    assert.equal(cityInterestUrl(geo, 'aurora'), '');
  }
  assert.equal(cityInterestUrl('CA-ON', '  '), '');
});
