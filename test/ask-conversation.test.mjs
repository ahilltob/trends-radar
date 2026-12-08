import assert from 'node:assert/strict';
import test from 'node:test';
import { runAskAgent } from '../server/ask-agent.mjs';
import { sendAsk } from '../server/ask-api.mjs';
import { RadarStore } from '../server/store.mjs';

const why = 'Why is this trending?';
const followup = 'What is the campaign about';
const purpose = 'The organizers are seeking temporary extensions for earthquake survivors whose open work permits are expiring.';
const announcement = 'The TS2023 delegation announced a public campaign to extend work permits for earthquake survivors.';

function conversation(kind) {
  const store = new RadarStore();
  const observedAt = new Date(Date.now() - 60_000).toISOString();
  store.apply({type:'feed',locationId:'CA',source:'google',time:observedAt,rows:[{title:'#ExtendTS2023'}]});
  const [topic] = store.topics.values();
  const context = {mode:'live',source:'google',country:'CA',placeId:'CA',topicId:topic.id,topicTitle:topic.title};
  const page = {url:'https://organizer.ca/news/delegation-update',title:'TS2023 delegation update',
    publishedAt:observedAt,excerpt:announcement+' '+purpose};
  const events = [], cache = new Map();
  store.request = async (path, init) => {
    const args = JSON.parse(init.body);
    events.push(path);
    if (path === 'rpc/write_trends_radar_ask_cache') cache.set(args.p_key,args.p_payload);
    else assert.equal(path,'rpc/read_trends_radar_ask_cache');
    return Response.json(cache.get(args.p_key) ?? null);
  };
  const fetchImpl = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const format = body.text?.format?.name;
    events.push(format || 'search');
    let output;
    if (body.tools?.some(tool=>tool.type==='web_search')) {
      output = [{type:'web_search_call',status:'completed',action:{type:'search',sources:[{url:page.url,title:page.title}]}}];
    } else {
      const input = JSON.parse(body.input.at(-1).content);
      const source = input.pages.find(item=>item.excerpt.includes(purpose));
      assert.ok(source);
      const detail = format === 'topic_answer';
      if (detail) {
        assert.equal(input.question,followup);
        assert.equal(input.selectedTopic,topic.title);
      } else assert.equal(format,'trend_explanation');
      const claims = [{kind:detail ? 'answer' : kind,
        statement:detail ? purpose : 'Organizers announced a public campaign for work permit extensions.',
        support:[{sourceId:source.sourceId,quote:detail ? purpose : announcement}]}];
      output = [{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({claims})}]}];
    }
    return Response.json({status:'completed',output});
  };
  async function ask(question, previous) {
    const body = {question,context};
    if (previous) {
      body.history = [{role:'user',content:why},{role:'assistant',content:previous.answer}];
      body.researchToken = previous.researchToken;
    }
    const res = {writeHead(status){this.status=status;},end(value){this.body=JSON.parse(value);}};
    await sendAsk({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)},res,{
      store,env:{OPENAI_API_KEY:'test',RADAR_READ_TOKEN:'a'.repeat(43)},readNews:async()=>({headlines:[]}),
      reserve:async()=>{events.push('reserve');return {reserved:true,attempt:'test-attempt'};},settle:async()=>{},
      run:input=>runAskAgent({...input,fetchImpl,readPages:async()=>[page],publisherPages:async()=>[]})
    });
    assert.equal(res.status,200);
    return res.body;
  }
  return {ask,events,page};
}

async function assertCampaignFollowup({ask,events,page}, previous) {
  const start = events.length;
  const answer = await ask(followup,previous);
  assert.deepEqual(events.slice(start),['reserve','topic_answer']);
  assert.equal(answer.researchStatus,'answered');
  assert.equal(answer.answer,purpose+' [1]');
  assert.deepEqual(answer.sources,[{title:page.title,url:page.url}]);
  assert.doesNotMatch(answer.answer,/feed|ranked|spike/i);
}

test('a campaign follow-up reuses publisher passages after a partial Why answer', async () => {
  const session = conversation('background');
  const first = await session.ask(why);
  assert.equal(first.researchStatus,'context');
  assert.ok(first.researchToken);
  assert.match(first.answer,/ranked #1/);
  assert.equal(session.events.includes('rpc/write_trends_radar_ask_cache'),false);
  await assertCampaignFollowup(session,first);
});

test('a complete cached Why answer skips the provider and still supports a campaign follow-up', async () => {
  const session = conversation('likely_trigger');
  const first = await session.ask(why);
  assert.equal(first.researchStatus,'explained');
  assert.ok(session.events.includes('rpc/write_trends_radar_ask_cache'));
  const start = session.events.length;
  const repeated = await session.ask(why);
  assert.deepEqual(session.events.slice(start),['rpc/read_trends_radar_ask_cache']);
  assert.equal(repeated.answer,first.answer);
  assert.ok(repeated.researchToken);
  await assertCampaignFollowup(session,repeated);
});
