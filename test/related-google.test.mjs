import test from 'node:test';
import assert from 'node:assert/strict';
import {indexReport} from '../public/replay-index.mjs';
import {packFirstSightings,unpackLiveReport} from '../public/observation-wire.mjs';
import {relatedGoogleTopics} from '../public/related-google.mjs';

const start = Date.UTC(2026,11,8,0);
const row = (topicId,source,locationId,hours,title) => ({
  topicId,source,locationId,time:new Date(start+hours*3600000).toISOString(),title
});
const topics = ['Cowboys','#DallasCowboys','cowboys vs seahawks','seahawks vs cowboys','SpaceCowboyship',
  'cowboys documentary','New York','new in york','new york parade'].map(title=>({id:title,title}));
const locations = ['CA','US','CA-ON','US-TX','x-ca'].map(id=>({
  id,country:id.includes('US')?'US':'CA',kind:id.length===2?'country':'region'
}));
const observations = [
  row('Cowboys','x','x-ca',0,'Cowboys'),row('#DallasCowboys','x','x-ca',-1,'#DallasCowboys'),
  row('#DallasCowboys','google','CA',4,'dallas cowboys'),row('#DallasCowboys','google','US-TX',3,'dallas cowboys'),
  row('cowboys vs seahawks','google','US',-3,'cowboys vs seahawks'),row('cowboys vs seahawks','google','CA',0.75,'cowboys vs seahawks'),
  row('cowboys vs seahawks','google','CA-ON',0.5,'cowboys vs seahawks'),
  row('seahawks vs cowboys','google','CA-ON',-1,'seahawks vs cowboys'),
  row('SpaceCowboyship','google','US',2,'SpaceCowboyship'),row('cowboys documentary','google','CA',-500,'cowboys documentary'),
  row('New York','x','x-ca',0,'New York'),row('new in york','google','CA',2,'new in york'),
  row('new york parade','google','CA',3,'new york parade')
];
const firstSightings=packFirstSightings(observations,topics);
const index=indexReport(unpackLiveReport({topics,locations,firstSightings}));

test('related Google links show the recorded spelling and a national timestamp, preserving each topic’s own history',()=>{
  const links=relatedGoogleTopics(index,'Cowboys',{preferredCountry:'CA'});
  assert.deepEqual(links.map(link=>link.title),['cowboys vs seahawks','dallas cowboys']);
  assert.equal(links[0].first.at,start+45*60000);
  assert.equal(links[0].place.id,'CA');
  assert.deepEqual(firstSightings.spellings,['dallas cowboys']);
  assert.equal(links[1].topicId,'#DallasCowboys');
  assert.deepEqual(index.byTopic.get('Cowboys').map(r=>r.source),['x']);
  assert.equal(index.byTopic.get('seahawks vs cowboys').length,1);
});

test('links respect geographic scope, time proximity and whole consecutive words across subjects',()=>{
  assert.deepEqual(relatedGoogleTopics(index,'Cowboys',{country:'US'}).map(link=>link.place.id),['US','US-TX']);
  assert.deepEqual(relatedGoogleTopics(index,'New York',{country:'CA'}).map(link=>link.title),['new york parade']);
  assert.deepEqual(relatedGoogleTopics(index,'cowboys documentary'),[]);
});
