import assert from 'node:assert/strict';
import test from 'node:test';
import { contradictsEventStatus, supportsCurrentEvent } from '../server/ask-current-event.mjs';

const observedAt = '2026-12-08T02:15:00Z', publishedAt = '2026-12-08T01:58:00Z';
function supported(topic,statement,quote,when=publishedAt) {
  return supportsCurrentEvent({statement,support:[{sourceId:1,quote}]},[{excerpt:quote,publishedAt:when}],
    {topic,observedAt,timeZone:'America/Toronto'});
}

test('timely reports can identify the current event, an announcement, or a result',()=>{
  assert.ok(supported('Cowboys','The Cowboys are likely trending because Dallas is playing Seattle in an NFL game.',
    'The Dallas Cowboys are playing the Seattle Seahawks in an NFL game tonight. The game kicked off at 8 p.m. ET on December 7.'));
  assert.ok(supported('Harbour Transit','Harbour Transit is likely trending because its workers went on strike, stopping bus service.',
    'Harbour Transit workers began a strike at 8 p.m. ET on December 7. The walkout has stopped bus service across the city.'));
  assert.ok(supported('Northbank','Northbank likely drew attention after it announced its downtown station closure.',
    'Northbank announced today it will close its downtown station on December 18.'));
  assert.ok(supported('Crane','Crane likely drew attention after the city council approved the Crane permit.',
    'The city council approved the Crane permit tonight.'));
});

test('a preview, a later article, a final score, or a date-only headline cannot certify live play',()=>{
  const live='The Cowboys may be trending because Dallas is playing Seattle in an NFL game.';
  const preview='Dallas and the Cowboys are playing Seattle in an NFL game next week.';
  const dispatch='The Dallas Cowboys are playing Seattle in an NFL game.';
  assert.equal(supported('Cowboys',live,preview),false);
  assert.equal(supported('Cowboys',live,'The Dallas Cowboys are playing Seattle in an NFL game starting at 11 p.m. ET tonight.'),false);
  assert.equal(supported('Cowboys',live,dispatch,'2026-12-08T02:16:00Z'),false);
  assert.equal(supported('Cowboys',live,dispatch,'2026-12-07'),false);
  assert.equal(supported('Cowboys',live,'Dallas and the Cowboys defeated Seattle in an NFL game.'),false);
  assert.equal(supported('Cowboys','The Cowboys likely drew attention after Dallas defeated Seattle in an NFL game.',dispatch),false);
});

test('fresh publication alone cannot qualify a retrospective, vague detail or shared name',()=>{
  assert.equal(supported('Mercury','Mercury likely drew attention after a spacecraft entered orbit.',
    'Mercury Records opened its vinyl shop in Venice last month.'),false);
  assert.equal(supported('Cowboys','The Cowboys may be trending because Dallas is playing Seattle.',
    'All on the ground, on their first four drives, to take a lead at halftime.'),false);
  assert.equal(supported('Civic Assembly','The Civic Assembly may be trending after it approved the housing permit.',
    'The Civic Assembly approved the housing permit on November 17, 2025.'),false);
  assert.equal(supported('Civic Assembly','The Civic Assembly may be trending after it approved the housing permit.',
    'The Civic Assembly approved the housing permit.','2026-12-05T09:00:00Z'),false);
});

test('an inline preview qualifier or stale dispatch vetoes an asserted event status across claim kinds',()=>{
  const scope={observedAt,timeZone:'America/Toronto'};
  const quote='The council is hearing the appeal';
  const preview={excerpt:quote+' tomorrow, according to its published meeting schedule.',publishedAt};
  const active={excerpt:quote+' now, and testimony has started.',publishedAt};
  const stale={...active,publishedAt:'2026-12-05T17:00:00Z'};
  const claim=(statement,support)=>({statement,support});
  const refs=[{sourceId:1,quote}];
  assert.equal(contradictsEventStatus(claim(quote+' now.',refs),[preview],scope),true);
  assert.equal(contradictsEventStatus(claim('The council finished hearing the appeal.',refs),[preview],scope),true);
  assert.equal(contradictsEventStatus(claim('The council finished hearing the appeal.',refs),[active],scope),true);
  assert.equal(contradictsEventStatus(claim(quote+' now.',refs),[stale],scope),true);
  assert.equal(contradictsEventStatus(claim('The council is scheduled to hear an appeal tomorrow.',refs),[preview],scope),false);
  assert.equal(contradictsEventStatus(claim(quote+' now.',[...refs,{sourceId:2,quote}]),[preview,active],scope),false);
  assert.equal(contradictsEventStatus(claim(quote+' now.',refs),[{...preview,excerpt:quote+'. The hearing is scheduled to begin at 11 p.m. ET.'}],scope),true);
  assert.equal(contradictsEventStatus(claim(quote+' now.',refs),[{...preview,excerpt:quote+' on December 14.'}],scope),true);
});

test('the Seahawks morning viewing guide supports the schedule even after the scheduled kickoff passes',()=>{
  // Reproduce the production citation with the publisher's preview wording.
  const quote='The Seattle Seahawks face the Dallas Cowboys on December 7, 2026 at Lumen Field';
  const guide={title:'How To Watch, Listen And Follow Seahawks vs. Cowboys In Week 13',
    excerpt:quote+' as part of Week 13 of the 2026 season. Kickoff is set for 5:15 p.m. PST.',
    publishedAt:'2026-12-07T17:00:00Z'};
  const scope={observedAt,timeZone:'America/Toronto'};
  const claim={statement:'Seattle and Dallas played their Week 13 game at Lumen Field on December 7.',
    support:[{sourceId:1,quote}]};
  assert.equal(contradictsEventStatus(claim,[guide],scope),true);
  assert.equal(contradictsEventStatus({...claim,statement:'Seattle and Dallas were scheduled to play at Lumen Field on December 7.'},[guide],scope),false);
  const dispatch={title:'Live dispatch',excerpt:'Dallas and Seattle have kicked off at Lumen Field.',publishedAt};
  assert.equal(contradictsEventStatus({...claim,support:[...claim.support,{sourceId:2,quote:dispatch.excerpt}]},[guide,dispatch],scope),false);

  const visit={title:'Official itinerary',excerpt:'The governor plans to visit the island and meet local officials.',publishedAt};
  for (const statement of ['The governor visited the island.','The governor met local officials.','The island meeting took place.']) {
    assert.equal(contradictsEventStatus({statement,support:[{sourceId:1,quote:visit.excerpt}]},[visit],scope),true);
  }
});

test('a contemporaneous intermediate result can confirm an event alongside the schedule',()=>{
  const scope={topic:'Cowboys',observedAt,timeZone:'America/Toronto'};
  const schedule={title:'How to watch in Week 13',excerpt:'The Seattle Seahawks face the Dallas Cowboys at Lumen Field in an NFL game.',publishedAt};
  const score={title:'Live coverage from Seattle',excerpt:'The Seahawks lead the Cowboys 21-10.',publishedAt};
  const statement='The Cowboys are likely trending because Dallas is playing the Seattle Seahawks in an NFL game.';
  function evaluate(dispatch) {
    const articles=[schedule,dispatch];
    const claim={statement,support:articles.map((page,i)=>({sourceId:i+1,quote:page.excerpt}))};
    return [contradictsEventStatus(claim,articles,scope),supportsCurrentEvent(claim,articles,scope)];
  }
  assert.deepEqual(evaluate(score),[false,true]);
  assert.deepEqual(evaluate({...score,excerpt:'The Seahawks are ahead of the Cowboys at the end of the first quarter.'}),[false,true]);
  assert.deepEqual(evaluate({...score,excerpt:'Our forecast: the Seahawks could lead the Cowboys 21-10.'}),[true,false]);
  assert.deepEqual(evaluate({...score,excerpt:'The Seahawks defeated the Cowboys by a final score of 21-10.'}),[true,false]);
  assert.deepEqual(evaluate({...score,publishedAt:'2026-12-05T17:00:00Z'}),[true,false]);
});

test('a live hearing bulletin reporting its first vote can confirm the session has started',()=>{
  const scope={topic:'Harbour Council',observedAt,timeZone:'America/Toronto'};
  const pages=[{title:'Hearing preview',excerpt:'Harbour Council is scheduled to hear the Riverside housing plan tonight.',publishedAt},
    {title:'Live updates from the council chamber',excerpt:'Harbour Council has voted 5-4 on the first Riverside amendment.',publishedAt}];
  const claim={statement:'Harbour Council may be trending because the Riverside housing hearing is in session.',
    support:pages.map((page,i)=>({sourceId:i+1,quote:page.excerpt}))};
  assert.equal(contradictsEventStatus(claim,pages,scope),false);
  assert.equal(supportsCurrentEvent(claim,pages,scope),true);
});

test('two live passages can identify a team through the sentence between them without importing a later outcome',()=>{
  const score='Seattle held a 30-10 lead at halftime.';
  const penalties='They had seven offsides penalties on defense.';
  const page={title:'Halftime report',publishedAt,excerpt:[
    score,'Seattle pressured the Cowboys throughout the opening half.',penalties,
    'An injury ended the half. The third quarter will start shortly.'
  ].join(' ')};
  const claim={statement:'The Cowboys were playing Seattle, which led 30-10 at halftime as Dallas struggled with offsides penalties.',
    support:[{sourceId:1,quote:score},{sourceId:1,quote:penalties}]};
  const scope={topic:'Cowboys',observedAt,timeZone:'America/Toronto'};
  assert.equal(contradictsEventStatus(claim,[page],scope),false);
  assert.equal(supportsCurrentEvent(claim,[page],scope),true);
  assert.equal(supportsCurrentEvent({...claim,statement:claim.statement.replace('30-10','30-20')},[page],scope),false);
});

test('a completed hearing phase supports activity, but an adjourned or future hearing cannot establish a live session',()=>{
  const scope={topic:'Harbour Council',observedAt,timeZone:'America/Toronto'};
  const claim={statement:'Harbour Council is in session and its first Riverside amendment passed 5-4.',
    support:[]};
  for (const [quote,allowed] of [
    ['Harbour Council has completed the first Riverside vote, adopting the opening amendment 5-4.',true],
    ['Harbour Council finished its hearing after adopting the Riverside amendment 5-4.',false],
    ['Harbour Council will meet tomorrow to consider the first Riverside amendment.',false]
  ]) {
    const page={title:'Live chamber updates',excerpt:quote,publishedAt};
    const backed={...claim,support:[{sourceId:1,quote}]};
    assert.equal(contradictsEventStatus(backed,[page],scope),!allowed);
    assert.equal(supportsCurrentEvent(backed,[page],scope),allowed);
  }
});
