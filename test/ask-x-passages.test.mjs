import assert from 'node:assert/strict';
import test from 'node:test';
import { numberXPassages, resolveXPassageClaims, xPassageFormat } from '../server/ask-x-passages.mjs';

test('numbered evidence preserves source text, times and abbreviated names',()=>{
  const sentences = ['Dr. Lee called the U.S. Senate at 8 p.m. ET.','Voting will resume on Dec. 8.'];
  const source = {type:'publisher',title:'Live at Civic Hall',excerpt:sentences.join('  ')};
  const [numbered] = numberXPassages([source]);
  assert.deepEqual(numbered,{type:'publisher',title:source.title,sourceId:1,
    passages:sentences.map((text,i)=>({passageId:i+1,text}))});
  for (const {text} of numbered.passages) assert.ok(source.excerpt.includes(text));
});

test('bylines, calls to subscribe and titles are excluded without losing short facts and long sentences',()=>{
  const first='Civic Hall considered a proposal. It passed.';
  const long='Delegates discussed '+Array.from({length:65},(_,i)=>'amendment '+i).join(', ')+' during the session.';
  const source={title:'Unconfirmed account',excerpt:'Byline: Dec. 7, 2026. Subscribe to our newsletter. '+first+'\r\n  \r\n'+long+' Read more.'};
  const [empty,numbered] = numberXPassages([{title:'A title alone'},source]);
  assert.deepEqual(empty.passages,[]);
  assert.equal(numbered.sourceId,2);
  assert.deepEqual(numbered.passages.map(part=>part.text),[first,long]);
  assert.ok(numbered.passages.every(part=>source.excerpt.includes(part.text)));
});

test('one invalid source or passage discards the entire claim and leaves independent valid claims intact',()=>{
  const sources=numberXPassages([{excerpt:'Workers began a strike outside the terminal.'},{excerpt:'The transit board began negotiations.'}]);
  const first={sourceId:1,passageId:1},second={sourceId:2,passageId:1};
  const claim={kind:'likely_trigger',statement:'The strike may explain the attention.',support:[first,second]};
  for (const bad of [{sourceId:1,passageId:999},{sourceId:3,passageId:1},{sourceId:0,passageId:1},
    {sourceId:'1',passageId:1},{sourceId:2,quote:'Invented source text'},{...first,quote:'Fabricated alternative'},
    {sourceId:1,passageId:0},null]) {
    assert.deepEqual(resolveXPassageClaims([{...claim,support:[first,bad]},claim],sources),[
      {...claim,support:[{sourceId:1,quote:sources[0].passages[0].text},{sourceId:2,quote:sources[1].passages[0].text}]}
    ]);
  }
  assert.equal(xPassageFormat.strict,true);
  const ref=xPassageFormat.schema.properties.claims.items.properties.support.items;
  assert.deepEqual(ref.required,['sourceId','passageId']);
  assert.equal(ref.additionalProperties,false);
});
