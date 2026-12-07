import test from 'node:test';
import assert from 'node:assert/strict';
import {renderExplanation} from '../server/ask-explanation.mjs';

const observationDate = 'December 6, 2026';
const articles = [
  {title:'Organizer announcement',url:'https://community.example/social-campaign',publishedAt:'2026-12-01',
    excerpt:'Temsilciler bakanla görüşmek için bir sosyal medya kampanyası başlattı.'},
  {title:'Community petition',url:'https://example.gov/extension-petition',
    excerpt:'The community petition requests a 36-month extension.'}
];
function output(claims) {
  return [{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({claims})}]}];
}
const background = {kind:'background',statement:'Organizers launched a social media campaign seeking a meeting with the minister.',
  support:[{sourceId:1,quote:'bakanla görüşmek için bir sosyal medya kampanyası başlattı'}]};

test('keeps sourced English background from an older foreign-language page when the trigger is unknown', () => {
  const result = renderExplanation(output([background]), articles, observationDate);
  assert.equal(result.partial,true);
  assert.equal(result.answer, background.statement + ' [1]\n\nThe sources explain the topic, but do not identify what prompted the spike on December 6, 2026.');
  assert.deepEqual(result.sources,[{url:articles[0].url,title:articles[0].title}]);
});

test('cites both passages used for a likely explanation and reuses each source number', () => {
  const trigger = {kind:'likely_trigger',statement:'The petition seeking a 36-month extension and the organizers’ social media campaign likely drew attention.',
    support:[{sourceId:2,quote:'requests a 36‐month   extension'},...background.support]};
  const result = renderExplanation(output([trigger,background]),articles,observationDate);
  assert.equal(result.partial,undefined);
  assert.equal(result.answer,trigger.statement+' [1] [2]\n\n'+background.statement+' [2]');
  assert.deepEqual(result.sources.map(source => source.url),[articles[1].url,articles[0].url]);
});

test('discards the entire unsupported claim but retains independently backed context', () => {
  const unverified = {kind:'likely_trigger',statement:'The government approved the petition on Sunday.',
    support:[background.support[0],{sourceId:2,quote:'The government approved the petition on Sunday.'}]};
  const result = renderExplanation(output([unverified,background]),articles,observationDate);
  assert.doesNotMatch(result.answer,/approved/);
  assert.equal(result.partial,true);
  assert.equal(result.sources.length,1);
});

test('source IDs and verbatim passages, rather than model URLs or titles, determine the rendered sources', () => {
  for (const invalid of [
    {...background,statement:articles[0].title},
    {...background,statement:'Find the answer at https://elsewhere.example.'},
    {...background,statement:'A report says so. [9]'},
    {...background,support:[{sourceId:'1',quote:articles[0].excerpt}]},
    {...background,support:[{sourceId:3,quote:articles[0].excerpt}]},
    {...background,support:[{sourceId:0,quote:articles[0].excerpt}]},
    {...background,support:[{sourceId:1,quote:'bakanla'}]},
    {...background,support:[{sourceId:1,quote:'Organizers launched a campaign.'}]}
  ]) assert.equal(renderExplanation(output([invalid]),articles,observationDate),null);
  assert.equal(renderExplanation(output([]),articles,observationDate),null);
  assert.equal(renderExplanation([{type:'web_search_call'}],articles,observationDate),null);
});
