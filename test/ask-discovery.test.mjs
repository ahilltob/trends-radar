import test from 'node:test';
import assert from 'node:assert/strict';
import { planTrendDiscovery, rankDiscoveryLeads } from '../server/ask-discovery.mjs';

const observed = '2026-12-07T02:00:00Z';
const scope = {topic:'#ExtendTS2023',audience:'Canada',localDate:'December 6, 2026'};
const announcement = {url:'https://mail.organizer.ca/news/october-drive',title:'TS2023 community calls for a three-day campaign',
  publishedAt:'2026-10-19',excerpt:'On October 19, members started posting using #ExtendTS2023.'};

test('searches for the initiative by name, site and local month when old sources explain only the hashtag', () => {
  const unrelated = {url:'https://region.org/news/today',title:'Stadium hosts its first game',
    publishedAt:'2026-12-06',excerpt:'The opening game attracted a large crowd.'};
  const plan = planTrendDiscovery(scope,[unrelated,announcement],observed);
  assert.equal(plan.needsUpdate,true);
  assert.deepEqual(plan.subjectVariants,['ExtendTS2023','Extend TS2023','TS2023']);
  assert.deepEqual(plan.suggestedQueries,['TS2023 Canada December 2026','site:organizer.ca TS2023 December 2026']);
  assert.equal(plan.backgroundAlreadyRead[0].title,announcement.title);
  const lowercase = planTrendDiscovery({...scope,topic:'#extendts2023'},[announcement],observed);
  assert.equal(lowercase.suggestedQueries[1],'site:organizer.ca TS2023 December 2026');
});

test('a fresh date alone cannot make an evergreen page or an October recap a timely explanation', () => {
  const fresh = {...announcement,publishedAt:'2026-12-05'};
  assert.equal(planTrendDiscovery(scope,[fresh],observed).needsUpdate,true);
  const update = {...fresh, excerpt:'On 1 December 2026, the TS2023 delegation asked the minister to meet.'};
  assert.equal(planTrendDiscovery(scope,[update],observed).needsUpdate,false);
  assert.equal(planTrendDiscovery(scope,[{...update,url:'https://organizer.ca/support-us'}],observed).needsUpdate,true);
  assert.equal(planTrendDiscovery(scope,[{...update,publishedAt:null}],observed).needsUpdate,true);
});

test('a timely topical article can finish discovery for an ordinary subject', () => {
  const article = {title:'City library opens',url:'https://local.org/articles/library',publishedAt:'2026-12-06',
    excerpt:'The city library opened last night.'};
  assert.equal(planTrendDiscovery({...scope,topic:'city library'},[article],observed).needsUpdate,false);
  assert.equal(planTrendDiscovery({...scope,topic:'other library'},[article],observed).needsUpdate,true);
});

test('fresh update fragments prompt another X search while a brief complete announcement can finish it',()=>{
  const scope = {topic:'Civic Hall',platform:'X'};
  const entry = {title:'Live updates at Civic Hall',url:'https://local.org/report',publishedAt:'2026-12-06'};
  for (const excerpt of ['all in favor, following the first four rounds of public debate.',
    'They did so after a long discussion at Civic Hall.', '…from Civic Hall after the ten-minute recess.']) {
    assert.equal(planTrendDiscovery(scope,[{...entry,excerpt}],observed).needsUpdate,true);
  }
  assert.equal(planTrendDiscovery(scope,[{...entry,excerpt:'Civic Hall reopens today.'}],observed).needsUpdate,false);
});

test('a recent guide can establish a schedule, but discovery checks for a dispatch once the start is near',()=>{
  // Both events have an explicit source time zone. The map audience could be anywhere.
  const guide = (title,excerpt)=>({title,excerpt,url:'https://example.org/news/today',publishedAt:'2026-12-07T12:00:00Z'});
  const cases = [
    ['Cowboys',guide('Cowboys at Seattle: how to watch','The Dallas Cowboys will play Seattle at 8 p.m. ET on December 7.')],
    ['Civic Hall',guide('Civic Hall budget hearing','Civic Hall is scheduled to host a budget hearing at 8 p.m. ET on December 7.')]
  ];
  for (const [topic,page] of cases) {
    const scope={topic,platform:'X',timeZone:'America/Los_Angeles'};
    assert.equal(planTrendDiscovery(scope,[page],'2026-12-07T19:00:00Z').needsUpdate,false);
    assert.equal(planTrendDiscovery(scope,[page],'2026-12-08T00:50:00Z').previewOnly,true);
    assert.equal(planTrendDiscovery(scope,[page],'2026-12-08T02:00:00Z').needsUpdate,true);
    const nextWeek={...page,excerpt:page.excerpt.replace('December 7','December 14')};
    assert.equal(planTrendDiscovery(scope,[nextWeek],'2026-12-08T02:00:00Z').needsUpdate,false);
  }
});

test('a dispatch, or an announcement which itself is timely news, can finish an X search',()=>{
  const scope={topic:'Harbour Transit',platform:'X'};
  const guide={title:'Harbour Transit vote preview',url:'https://example.org/vote-guide',publishedAt:'2026-12-07T12:00:00Z',
    excerpt:'Harbour Transit workers are expected to vote on the contract tonight.'};
  const live={...guide,title:'Labour bulletin',excerpt:'Harbour Transit workers have begun voting on their contract. Counting is scheduled for midnight.'};
  const decision={...guide,title:'Harbour Transit announces new night routes',
    excerpt:'Harbour Transit announced its new route on December 7. The service will begin in January.'};
  const snapshot='2026-12-08T02:00:00Z';
  assert.equal(planTrendDiscovery(scope,[guide],snapshot).needsUpdate,true);
  assert.equal(planTrendDiscovery(scope,[guide,live],snapshot).needsUpdate,false);
  assert.equal(planTrendDiscovery(scope,[decision],snapshot).needsUpdate,false);
  assert.equal(planTrendDiscovery({...scope,platform:'Google'},[guide],snapshot).needsUpdate,false);
});

test('status research opens a dated dispatch before another how-to-follow guide',()=>{
  const guide={title:'Civic Hall hearing: how to attend and live stream',url:'https://paper.ca/2026/12/06/civic-hall-preview'};
  const official={title:'Official bulletin: Civic Hall hearing is underway',url:'https://council.ca/2026/12/06/bulletin'};
  const chronicle={title:'Civic Hall live updates from the chamber',url:'https://ledger.ca/live-updates'};
  const choices=rankDiscoveryLeads([guide,chronicle,official],{topic:'Civic Hall',observedAt:observed,preferUpdates:true});
  assert.deepEqual(choices,[official,chronicle,guide]);
});

test('dated X searches try the recent edition ahead of archives, duplicates and standing pages',()=>{
  const current = {url:'https://paper.ca/2026/12/06/council-meeting',title:'Civic Hall meeting live coverage'};
  const archive = {...current,url:'https://paper.ca/2024/01/15/council-meeting'};
  const background = {url:'https://city.ca/2024/hall',title:'Civic Hall events'};
  const directory = {url:'https://city.ca/archive',title:'Civic Hall archive'};
  const dispatch = {url:'https://reporter.ca/update',title:'The council vote is underway'};
  const ranked = rankDiscoveryLeads([archive,background,directory,dispatch,current],{topic:'Civic Hall',observedAt:observed});
  assert.deepEqual(ranked,[current,dispatch,background,directory]);
  const mirror = {...archive,url:archive.url.replace('paper.ca','syndicate.ca')};
  assert.deepEqual(rankDiscoveryLeads([mirror,current],{topic:'Civic Hall',observedAt:observed,knownArticles:[archive]}),[current]);
});

test('targeted discovery keeps novel useful pages ahead of mirrors and standing pages without dropping foreign results', () => {
  const update = {url:'https://www.organizer.ca/news/update',title:'TS2023 December meeting request'};
  const other = {url:'https://gazette.ca/report',title:'Nouveau rassemblement'};
  const about = {url:'https://www.organizer.ca/about',title:'TS2023'};
  const links = [{url:'https://www.organizer.ca/news/october-drive?utm_source=search',title:'An old article'},about,
    other,update,{url:'https://other.org/reprint',title:update.title}];
  assert.deepEqual(rankDiscoveryLeads(links,{topic:scope.topic,month:'December 2026',knownArticles:[announcement]}),
    [update,other,about]);
  assert.deepEqual(rankDiscoveryLeads([other,update],{topic:scope.topic}),[update,other]);
});
