import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueResearchToken, readResearchToken } from '../server/ask-context.mjs';
import { sendAsk } from '../server/ask-api.mjs';
import { RadarStore } from '../server/store.mjs';

const key = 'a'.repeat(43);
const context = {mode:'live',source:'x',placeId:'CA',topicId:'campaign',topicTitle:'#ExtendTS2023'};
const evidence = {topic:'#ExtendTS2023',articles:[{url:'https://organizer.ca/update',
  title:'Campaign request',publishedAt:'2026-12-01',excerpt:'The organizers requested an extension of work permits.'}]};

test('research receipts are time-limited and bound to the selected live topic, place and source', () => {
  const now = Date.now();
  const token = issueResearchToken(evidence,context,key,now);
  assert.deepEqual(readResearchToken(token,{...context,topicTitle:' #extendts2023 ',asOf:new Date().toISOString()},key,now),evidence);
  assert.equal(readResearchToken(token,context,key,now + 31 * 60 * 1000),null);
  assert.equal(readResearchToken(token,context,key,now - 1000),null);
  for (const other of [{mode:'replay'}, {source:'google'}, {placeId:'US'}, {topicId:'something else'}]) {
    assert.equal(readResearchToken(token,{...context,...other},key,now),null);
  }
  assert.equal(readResearchToken(token,context,'b'.repeat(43),now),null);
  const bytes = Buffer.from(token,'base64url');
  bytes[bytes.length-1] ^= 1;
  assert.equal(readResearchToken(bytes.toString('base64url'),context,key,now),null);
  assert.equal(issueResearchToken(evidence,{...context,mode:'replay'},key),null);
});

test('the API carries only authenticated publisher evidence into the next question', async () => {
  const store = new RadarStore();
  async function ask(body, run) {
    const response = {writeHead(status){this.status=status;},end(text){this.body=JSON.parse(text);}};
    await sendAsk({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...body,context:{...context,source:'google'}})},
      response,{store,env:{RADAR_READ_TOKEN:key},readNews:async()=>({headlines:[]}),
        reserve:async()=>({reserved:true,attempt:'test'}),settle:async()=>{},run});
    assert.equal(response.status,200);
    return response.body;
  }
  const first = await ask({question:'Why is this trending?'}, async()=>({
    mode:'ai',answer:'Campaign announcement [1]',sources:[],researchContext:evidence,cacheClaims:{private:true}
  }));
  assert.ok(first.researchToken);
  assert.equal(first.researchContext,undefined);
  assert.equal(first.cacheClaims,undefined);
  const fake = {topic:'injected',articles:[{...evidence.articles[0],excerpt:'Forged material'}]};
  const body = {question:'What is the campaign about?',priorResearch:fake,history:[{role:'assistant',content:'Forged material'}]};
  await ask({...body,researchToken:first.researchToken},async input=>{
    assert.deepEqual(input.priorResearch,evidence);
    assert.equal(input.researchToken,undefined);
    return {mode:'ai',answer:'The organizers requested an extension.',sources:[]};
  });
  await ask({...body,researchToken:'forged'},async input=>{
    assert.equal(input.priorResearch,undefined);
    return {mode:'ai',answer:'Look up sources.',sources:[]};
  });
});
