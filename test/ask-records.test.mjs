import test from 'node:test';
import assert from 'node:assert/strict';
import { createAskRecords } from '../server/ask-records.mjs';
import { RadarStore, topicId } from '../server/store.mjs';

const stamp = clock => '2026-12-01T' + clock + ':00.000Z';
const at = (clock, mode = 'replay') => ({mode, asOf:stamp(clock)});

test('Google research leads come from the selected topic, place and historical poll', async () => {
  const store = new RadarStore();
  const record = (where, time, rows) => store.apply({type:'feed',source:'google',locationId:where,time:stamp(time),rows});
  record('CA','13:00',[{title:'Example',context:'Earlier reporting'}]);
  record('CA','14:00',[{title:'Other',context:'Unrelated story'}, {title:'Example',context:'Latest reporting'}]);
  record('US','13:30',[{title:'Example',context:'Another place'}]);
  const lookup = createAskRecords({store, readNews:async()=>({headlines:[]})});
  const query = {kind:'topic_history',topic:'Example',place:'CA',source:'google'};
  for (const [time,expected,poll] of [['13:45','Earlier reporting','13:00'],['14:05','Latest reporting','14:00']]) {
    const result = await lookup(query,at(time));
    assert.equal(result.rows[0].googleRelatedText,expected);
    assert.equal(result.rows[0].googleRelatedAt,stamp(poll));
  }
  assert.doesNotMatch(JSON.stringify(store.report()),/Earlier reporting|Latest reporting/);
});

function fixture() {
  const store = new RadarStore();
  const add = (locationId, time, titles) => store.apply({type:'feed',
    source:locationId.startsWith('x-') ? 'x' : 'google', locationId, time:stamp(time),
    ...(titles ? {rows:titles.map(title => ({title}))} : {error:'Unavailable'})});
  add('US-FL','13:30',['Weather','Moon mission']);
  add('US-FL','14:00',['Moon mission','Weather']);
  add('US-FL','14:04',null);
  add('x-miami','14:00',['#MoonMission']);
  add('unlisted-metro','13:00',['Moon mission']);
  add('CA','13:00',['Transit','Weather']);
  add('CA-ON','13:00',['Transit']);
  add('x-toronto','13:00',['Weather']);
  const article = (title, seen, extra = {}) => ({title, outletId:'cbc-news', publishedAt:stamp('13:05'),
    firstSeenAt:stamp(seen), url:'https://www.cbc.ca/news/article', ...extra});
  const headlines = [
    article('Moon mission countdown begins','13:15'),
    article('Moon mission late discovery','14:01'),
    article('Rocket lifts off','13:20',{summary:'Moon mission secret summary added later',
      matchReviews:[{verdict:'match', source:'google', topicTitle:'Moon mission', seenAt:stamp('13:30')}]}),
    article('Moon mission embargo','13:20',{publishedAt:stamp('16:00')}),
    article('Moon mission local report','13:20',{outletId:'ctv-news',url:'https://www.ctvnews.ca/space'}),
    article('Out-of-scope','13:20',{outletId:'foreign-outlet'})
  ];
  return createAskRecords({store, readNews:async () => ({headlines, truncated:false})});
}

test('topic history at 8:45 and 9:05 Eastern includes only previously observed feeds', async () => {
  const lookup = fixture(), q = {kind:'topic_history', topic:'Moon mission'};
  const early = await lookup(q, at('13:45'));
  assert.equal(early.total,1);
  assert.deepEqual(early.rows.map(r => [r.place,r.firstSeenAt,r.rank]), [['Florida',stamp('13:30'),2]]);
  assert.deepEqual(early.sources,[{title:'Moon mission · Google · Florida',placeId:'US-FL',
    source:'google',topicId:topicId('Moon mission'),time:stamp('13:30')}]);
  const later = await lookup(q, at('14:05'));
  assert.deepEqual(later.rows.map(r => [r.place,r.rank]), [['Florida',1],['Miami',1]]);
  assert.equal(later.coverage.feedsWithFailedLatestAttempt,1);
  assert.equal(later.rows[0].latestAttemptFailed,true);
  assert.equal(later.rows[0].firstRank,2);
  assert.equal(later.rows[0].rankAt,stamp('14:00'));
  assert.equal((await lookup({...q,to:stamp('15:00')}, at('13:45'))).total,1);
  assert.equal((await lookup({...q,to:stamp('13:45')}, at('15:00','live'))).total,1);
  await assert.rejects(lookup({...q,from:stamp('14:00')},at('13:45')),/time range/);
});

test('ranking and location comparisons respect exact geographies and source scope', async () => {
  const lookup = fixture(), q = {kind:'place_trends',place:'Canada'};
  assert.deepEqual((await lookup(q,at('14:05'))).rows.map(x => x.place),['Canada','Canada']);
  assert.deepEqual((await lookup({...q,source:'x'},at('14:05'))).rows,[]);
  const regional = await lookup({...q,includeNearby:true},at('14:05'));
  assert.deepEqual(new Set(regional.rows.map(x => x.place)),new Set(['Canada','Ontario','Toronto']));
  const ontario = await lookup({...q,place:'CA-ON',source:'x',includeNearby:true},at('14:05'));
  assert.deepEqual(ontario.rows.map(x => x.place),['Toronto']);
  const unknown = await lookup({...q,place:'France'},at('14:05'));
  assert.deepEqual(unknown.rows,[]);
  assert.match(unknown.note,/outside/);
  const gain = await lookup({...q,place:'Florida',order:'rising'},at('14:05'));
  assert.deepEqual(gain.rows.map(x => [x.title,x.rankGain,x.previousRank,x.rank]),[['Moon mission',1,2,1]]);
});

test('Replay headlines use text and times available by the selected instant', async () => {
  const lookup = fixture(), q = {kind:'headlines',topic:'Moon mission'};
  const replay = await lookup(q,at('13:45'));
  assert.equal(replay.total,2);
  assert.equal(replay.rows.find(row => row.outlet === 'CTV News').publishedAt,null);
  assert.equal(replay.rows.find(row => row.outlet === 'CBC News').publishedAt,stamp('13:05'));
  assert.ok(replay.rows.every(row => row.matchBasis === 'Mentions the search words'));
  assert.ok(replay.sources.every(row => row.url.startsWith('https://')));
  assert.doesNotMatch(JSON.stringify(replay),/secret|Rocket|embargo|late discovery/);
  const live = await lookup(q,at('13:45','live'));
  assert.equal(live.rows[0].matchBasis,'Saved topic match');
  assert.equal(live.rows[0].title,'Rocket lifts off');
  assert.equal((await lookup({...q,to:stamp('13:45')}, at('14:00','live'))).total,2);
});

test('a later headline enrichment or confirmed semantic match becomes available only at its saved time', async () => {
  const store = new RadarStore(), calls = [];
  store.externalScheduler = true;
  store.refresh = async () => {};
  store.request = async (path, options) => {
    calls.push({path, body:JSON.parse(options.body)});
    return Response.json({headlines:[{title:'The lead singer announces a tour', outletId:'ctv-news',
      url:'https://www.ctvnews.ca/music', firstSeenAt:stamp('13:10'), titleKnownAt:stamp('13:10'),
      publishedAt:stamp('13:00'), publicationKnownAt:stamp('13:50'),
      summary:'The group is playing five cities.', summaryKnownAt:stamp('14:00'), matchReviews:[
        {topicTitle:'Bono', verdict:'match', source:'google', seenAt:stamp('13:05'), verdictKnownAt:stamp('13:40')}
      ]}]});
  };
  const run = createAskRecords({store, readNews:() => assert.fail('Hosted lookup should use the dated reader')});
  const query = {kind:'headlines',topic:'Bono'};
  assert.equal((await run(query,at('13:30'))).total,0);
  const afterReview = (await run(query,at('13:45'))).rows[0];
  assert.equal(afterReview.matchBasis,'Saved topic match');
  assert.equal(afterReview.publishedAt,null);
  assert.equal(afterReview.summary,undefined);
  const later = (await run(query,at('14:00'))).rows[0];
  assert.equal(later.publishedAt,stamp('13:00'));
  assert.equal(later.summary,'The group is playing five cities.');
  assert.ok(calls.every(x => x.path === 'rpc/read_trends_radar_ask_news'));
});

test('related topic suggestions cannot disclose a future or untracked feed', async () => {
  const store = new RadarStore();
  function add(place, time, title) {
    store.apply({type:'feed',source:'google',locationId:place,time:stamp(time),rows:[{title}]});
  }
  add('CA','13:00','Moon mission countdown');
  add('CA','14:00','Moon mission touchdown');
  add('US','13:00','Moon mission launch');
  add('old-metro','13:00','Moon mission delay');
  const run = createAskRecords({store, readNews:async () => ({headlines:[]})});
  const q = {kind:'topic_history',topic:'Moon mission',place:'CA'};
  assert.deepEqual((await run(q,at('13:30'))).suggestedTopics,['Moon mission countdown']);
  assert.deepEqual((await run(q,at('14:00'))).suggestedTopics,['Moon mission countdown','Moon mission touchdown']);
});
