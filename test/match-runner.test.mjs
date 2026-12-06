import assert from 'node:assert/strict';
import test from 'node:test';
import { actionRelay, judge, processMatches } from '../scripts/match-runner.mjs';

const pair = {id:'saved-id', headline:'La grève des postes se poursuit', summary:'',
  topicTitle:'Canada Post strike', topicContext:''};

test('the runner uses original text and saves only model evidence verified against both sides', async () => {
  async function http(url, options) {
    assert.equal(url, 'http://127.0.0.1:8087/v1/chat/completions');
    const input = JSON.parse(options.body);
    const [data] = JSON.parse(input.messages[1].content);
    assert.equal(data.headline, pair.headline);
    assert.equal(data.id, undefined);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({decisions:[{
      index:0,verdict:'match',reason:'Two sides identify a postal strike.',
      articleEvidence:'invented words',trendEvidence:'Canada Post strike'
    }]})}}]});
  }
  const [decision] = await judge([pair],http);
  assert.equal(decision.id, 'saved-id');
  assert.equal(decision.verdict, 'unclear');
});

test('the runner leases, processes and saves both queues, then ends when they are empty', async () => {
  let doc = {id:111,text:'Montreal'}, next = pair, planned = 1;
  const saving = new Set();
  async function rpc(op,args) {
    if (op === 'sync') return {events:0,remaining:false};
    if (op === 'plan') {const n=planned; planned=0; return n;}
    if (op === 'claimEmbeddings') {if(!doc) return []; const row=doc; doc=null; saving.add(args.lease); return [row];}
    if (op === 'claimReviews') {if(!next)return []; const row=next; next=null; saving.add(args.lease);return [row];}
    assert.ok(saving.has(args.lease));
    if (op === 'finishEmbeddings') assert.deepEqual(args.items,[{id:111,embedding:[1]}]);
    if (op === 'finishReviews') assert.equal(args.items[0].id,'saved-id');
    return 1;
  }
  const totals = await processMatches({rpc, embed:async texts=>{assert.deepEqual(texts,['Montreal']);return [[1]];},
    review:async()=>[{id:'saved-id',verdict:'match'}], log(){}});
  assert.deepEqual(totals,{events:0,embeddings:1,planned:1,reviews:1,matches:1});
});

test('the action exchanges only its own identity and pins the relay destination', async () => {
  const calls=[];
  const rpc=actionRelay({RADAR_SUPABASE_ANON_KEY:'public-project-id', ACTIONS_ID_TOKEN_REQUEST_URL:'https://actions.example/identity?old=1',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN:'job-scope'},async(url, options)=>{
    calls.push(String(url));
    if(calls.length===1){
      assert.equal(url.searchParams.get('audience'),'trends-radar-semantic-runner');
      assert.equal(options.headers.Authorization,'Bearer job-scope');
      return Response.json({value:'head.claims.signature'});
    }
    assert.equal(String(url),'https://hvaykfwiswlvgpuavtjf.supabase.co/functions/v1/radar-match-runner');
    assert.equal(options.headers.Authorization,'Bearer public-project-id');
    assert.equal(options.headers['x-radar-runner-identity'],'head.claims.signature');
    assert.deepEqual(JSON.parse(options.body),{operation:'sync',limit:300});
    return Response.json({events:3});
  });
  assert.deepEqual(await rpc('sync',{limit:300}),{events:3});
  await rpc('sync',{limit:300});
  assert.equal(calls.length,3);
});

test('initial search has access to multiple batches of multilingual vectors', async () => {
  const waiting = Array.from({length:110},(_,i)=>({id:i,text:'document '+i}));
  let stored=0, atFirstPlan;
  async function rpc(op,args) {
    if (op==='sync') return {events:0,remaining:false};
    if (op==='claimEmbeddings') return waiting.splice(0,args.limit);
    if (op==='finishEmbeddings') { stored+=args.items.length; return args.items.length; }
    if (op==='plan') { atFirstPlan??=stored; return 0; }
    if (op==='claimReviews') return [];
    throw Error('Unexpected operation.');
  }
  await processMatches({rpc,embed:async texts=>texts.map(()=>[1]),log(){}});
  assert.equal(atFirstPlan,110);
});
