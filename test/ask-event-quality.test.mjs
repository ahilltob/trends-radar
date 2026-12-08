import test from 'node:test';
import assert from 'node:assert/strict';
import { runAskAgent } from '../server/ask-agent.mjs';

// Fictional dispatches. The first trend observation is after the reported
// event starts and before the final result could have been known.
const observedAt = '2026-12-08T02:15:00Z';
const runStartedAt = '2026-12-08T02:00:00Z';
const news = (slug, title, excerpt, publishedAt = '2026-12-08T01:58:00Z') => ({
  url:'https://reporter.example/'+slug, title, excerpt, publishedAt
});
const detail = news('halftime', 'Cowboys game updates',
  'all on the ground, on their first four drives, take a 30-10 lead at halftime.');
const game = news('live-report', 'Monday football live coverage',
  'The Dallas Cowboys are playing the Seattle Seahawks in an NFL game tonight. The game kicked off at 8 p.m. ET on December 7.');
const final = news('final', 'Final result in Dallas',
  'The Dallas Cowboys won their game against Seattle in overtime, 38-35.', '2026-12-08T05:42:00Z');
const strike = news('union-walkout', 'Overnight transit service bulletin',
  'Harbour Transit workers began a strike at 8 p.m. ET on December 7. The walkout has stopped bus service across the city.');

function checkedClaims(claims) {
  return {status:'completed',output:[{type:'message',role:'assistant',
    content:[{type:'output_text',text:JSON.stringify({claims})}]}]};
}

async function askWhy(topic, searchResults, synthesize) {
  const opened = [], checked = [];
  let searches = 0;
  const answer = await runAskAgent({
    question:'Why is this trending?', apiKey:'fixture',
    context:{mode:'live',source:'x',country:'CA',topicTitle:topic,asOf:observedAt,timeZone:'America/Toronto'},
    postSample:{title:topic,searchScope:'regional',posts:[],observation:{title:topic,locationId:'x-ca',observedAt,runStartedAt}},
    lookup:()=>assert.fail('the verified X observation is already available'),
    searchXNews:async()=>({status:'empty',stories:[]}),
    readPages:async leads=>{
      const pages = leads.map(lead=>searchResults.flat().find(page=>page.url===lead.url)).filter(Boolean);
      opened.push(...pages.map(page=>page.url));
      return pages;
    },
    fetchImpl:async (_url,{body})=>{
      const request = JSON.parse(body);
      if (request.tools?.some(tool=>tool.type==='web_search')) {
        const batch = searchResults[searches++] || [];
        const sources = batch.map(({url,title})=>({url,title}));
        return Response.json({status:'completed',output:[{type:'web_search_call',status:'completed',action:{type:'search',sources}}]});
      }
      const {sources} = JSON.parse(request.input[0].content);
      checked.push(sources);
      return Response.json(synthesize(sources));
    }
  });
  return {answer,opened,checked};
}

test('a recent play-by-play fragment prompts a search for the game in progress at the selected time',async()=>{
  const {answer,opened,checked} = await askWhy('Cowboys',[[detail],[game,final]],sources=>{
    const lead = sources.find(source=>source.passages.some(part=>part.text.includes('Dallas Cowboys are playing')));
    if (!lead) return checkedClaims([{kind:'reported_context',statement:detail.excerpt,
      support:[{sourceId:sources[0].sourceId,passageId:1}]}]);
    return checkedClaims([{kind:'likely_trigger',
      statement:'The Cowboys are likely trending because Dallas is playing Seattle in an NFL game.',
      support:lead.passages.map(({passageId})=>({sourceId:lead.sourceId,passageId}))}]);
  });
  assert.ok(opened.includes(game.url),'look beyond a fresh page whose body has only a secondary detail');
  assert.match(answer.answer.split('\n')[0],/Cowboys/i);
  assert.match(answer.answer.split('\n')[0],/Seattle|Seahawks/i);
  assert.match(answer.answer.split('\n')[0],/playing|game|matchup/i);
  assert.ok(answer.sources.some(source=>source.url===game.url));
  assert.ok(checked.flat().every(source=>source.passages.every(part=>!part.text.includes('overtime'))));
  assert.doesNotMatch(answer.answer,/overtime|38-35|one publisher reported/i);
});

test('a dated dispatch on a transit strike can explain the trend even if X News returns no story',async()=>{
  const {answer} = await askWhy('Harbour Transit',[[strike]],sources=>checkedClaims([{
    kind:'likely_trigger',statement:'Harbour Transit is likely trending because its workers went on strike, stopping bus service.',
    support:sources[0].passages.map(({passageId})=>({sourceId:sources[0].sourceId,passageId}))
  }]));
  assert.equal(answer.researchStatus,'explained');
  assert.match(answer.answer,/Harbour Transit/i);
  assert.match(answer.answer,/strike/i);
  assert.match(answer.answer,/bus service/i);
  assert.doesNotMatch(answer.answer,/one publisher reported|publisher wrote/i);
  assert.deepEqual(answer.sources.map(source=>source.url),[strike.url]);
});

for (const outcome of ['unavailable','empty','unsupported']) {
  test(outcome+' synthesis never presents a standalone score fragment as the answer',async()=>{
    const {answer} = await askWhy('Cowboys',[[detail]],sources=>{
      if (outcome==='unavailable') return {status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]};
      if (outcome==='empty') return checkedClaims([]);
      return checkedClaims([{kind:'likely_trigger',statement:'The Cowboys may be trending because they won the game.',
        support:[{sourceId:sources[0].sourceId,passageId:1}]}]);
    });
    assert.notEqual(answer.researchStatus,'explained');
    assert.doesNotMatch(answer.answer,/all on the ground|30-10|four drives|won the game|one publisher reported/i);
  });
}

test('when synthesis fails, a complete published event can still lead the answer in plain English',async()=>{
  const {answer} = await askWhy('Harbour Transit',[[strike]],()=>{
    return {status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]};
  });
  const lead = answer.answer.split('\n')[0];
  assert.match(lead,/Harbour Transit workers began a strike/i);
  assert.doesNotMatch(lead,/one publisher reported|publisher wrote/i);
  assert.deepEqual(answer.sources.map(source=>source.url),[strike.url]);
});

test('an unrelated publisher story cannot establish a trend explanation by sharing its name with a later event',async()=>{
  const brand = news('market', 'New shop opens in Venice',
    'Mercury Records opened a shop in Venice last month with a selection of rare vinyl.');
  const later = news('space', 'Mercury mission results',
    'The Mercury probe sent its first images from orbit.', '2026-12-08T04:00:00Z');
  const {answer,checked} = await askWhy('Mercury',[[brand,later]],sources=>checkedClaims([{
    kind:'likely_trigger',statement:'Mercury is likely trending because a probe sent its first images from orbit.',
    support:[{sourceId:sources[0].sourceId,passageId:1}]
  }]));
  assert.notEqual(answer.researchStatus,'explained');
  assert.doesNotMatch(answer.answer,/probe|orbit|first images/i);
  assert.ok(answer.sources.every(source=>source.url!==later.url));
  assert.ok(checked.flat().every(source=>source.passages.every(part=>!part.text.includes('probe sent'))));
});

test('a spare response can recover a supported event from the same articles without another web search',async()=>{
  let attempts = 0;
  const {answer,opened} = await askWhy('Harbour Transit',[[strike]],sources=>{
    attempts++;
    const claim = attempts===1 ? {kind:'reported_context',statement:'The strike is over.',support:[{sourceId:1,passageId:999}]} :
      {kind:'reported_context',statement:'Harbour Transit workers went on strike, stopping the city’s bus service.',
        support:sources[0].passages.map(({passageId})=>({sourceId:sources[0].sourceId,passageId}))};
    return checkedClaims([claim]);
  });
  assert.equal(attempts,2);
  assert.deepEqual(opened,[strike.url]);
  assert.match(answer.answer,/workers went on strike/);
  assert.deepEqual(answer.sources.map(source=>source.url),[strike.url]);
});
