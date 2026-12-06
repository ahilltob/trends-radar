import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handleMatching, embeddingTag } from '../supabase/functions/radar-match/handler.mjs';
import { validateReviews, reviewerTag, readCompletion, readTranslations } from '../supabase/functions/radar-match/review.mjs';

const token = 'a'.repeat(64), grant = 'b'.repeat(64);
const env = {SUPABASE_SERVICE_ROLE_KEY:'sb_secret_fixture',SUPABASE_URL:'https://project.example'};
const gateway = 'https://radar.example/api/match-model';
const request = (value=token) => new Request('https://project.example/functions/v1/radar-match', {
  method:'POST',headers:{'x-radar-cron':value}
});
const vector = Array.from({length:384}, (_,i)=>i===0 ? 1 : 0);
const pair = {id:'p1',headline:'Les facteurs quittent le travail',summary:'Les salariés de Postes Canada en grève.',
  topicTitle:'Canada Post strike',topicContext:'',source:'google'};
const decision = {index:0,verdict:'match',reason:'The postal workers and strike both match.',
  articleEvidence:'Postes Canada en grève',trendEvidence:'Canada Post strike'};
const completion = content => Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});

test('matching authenticates before touching any model, embedding queue or article', async () => {
  const never = () => assert.fail('unexpected model or database access');
  assert.equal((await handleMatching(request('bad'),env,never,never)).status,403);
  const denied = async (url,init) => {
    assert.equal(url.pathname,'/rest/v1/rpc/authorize_trends_radar_match');
    assert.deepEqual(JSON.parse(init.body),{p_token:token});
    return Response.json({code:'42501'},{status:403});
  };
  assert.equal((await handleMatching(request(),env,denied,never)).status,403);
  assert.deepEqual(await (await handleMatching(request(),env,()=>Response.json(null),never)).json(),{status:'paused'});
});

test('worker translates French only for search, binds each model payload to a grant, and saves original-language evidence', async () => {
  const calls = [], embedInputs = [], saved = [], digests = new Set();
  let lease;
  const api = async (url,opts) => {
    const args = JSON.parse(opts.body);
    if (url.href===gateway) {
      assert.ok(digests.delete(createHash('sha256').update(opts.body).digest('hex')));
      assert.equal(opts.headers['x-radar-model-grant'],grant);
      assert.equal(opts.headers.apikey,undefined);
      assert.equal(opts.headers.Authorization,undefined);
      if (args.purpose === 'translate') {
        assert.deepEqual(args.texts,[pair.headline]);
        return completion({translations:[{index:0,text:'Postal workers walk off the job'}]});
      }
      assert.equal(args.purpose,'review');
      assert.deepEqual(args.pairs,[{headline:pair.headline,summary:pair.summary,topicTitle:pair.topicTitle,topicContext:''}]);
      return completion({decisions:[decision]});
    }
    assert.equal(url.origin,env.SUPABASE_URL);
    assert.equal(opts.headers.apikey,env.SUPABASE_SERVICE_ROLE_KEY);
    const name = url.pathname.split('/').pop();
    calls.push(name);
    switch (name) {
      case 'authorize_trends_radar_match': return Response.json(gateway);
      case 'sync_trends_radar_match_inputs': return Response.json({events:17});
      case 'claim_trends_radar_match_embeddings':
        lease=args.p_lease; assert.equal(args.p_model,embeddingTag);
        return Response.json([{id:'d1',text:pair.headline,language:'fr'},{id:'d2',text:pair.topicTitle}]);
      case 'issue_trends_radar_model_grant': digests.add(args.p_digest);return Response.json(grant);
      case 'finish_trends_radar_match_embeddings':
        assert.equal(args.p_lease,lease); saved.push(...args.p_items);
        return Response.json(args.p_items.length);
      case 'plan_trends_radar_matches': return Response.json(2);
      case 'claim_trends_radar_match_reviews':
        assert.equal(args.p_model,reviewerTag); return Response.json([pair]);
      case 'finish_trends_radar_match_reviews':
        assert.equal(args.p_lease,lease); assert.equal(args.p_items[0].id,'p1');
        assert.equal(args.p_items[0].articleEvidence,decision.articleEvidence); return Response.json(1);
      default: assert.fail('unexpected RPC '+name);
    }
  };
  const result = await handleMatching(request(),env,api,async text=>{embedInputs.push(text); return new Float32Array(vector);});
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{status:'ready',events:17,embedded:2,planned:2,reviewed:1});
  assert.deepEqual(embedInputs,['Canada Post strike','Postal workers walk off the job']);
  assert.deepEqual(saved,[{id:'d2',embedding:vector},{id:'d1',embedding:vector}]);
  assert.equal(calls.filter(name=>name==='issue_trends_radar_model_grant').length,2);
});

test('a translation outage leaves the document pending while other embeddings and queued reviews finish', async () => {
  const saved = [];
  const api = async (url,opts) => {
    const args = JSON.parse(opts.body);
    if (url.href===gateway) {
      return args.purpose === 'translate' ? new Response(null,{status:503}) : completion({decisions:[decision]});
    }
    switch (url.pathname.split('/').pop()) {
      case 'authorize_trends_radar_match': return Response.json(gateway);
      case 'sync_trends_radar_match_inputs': return Response.json({events:5});
      case 'claim_trends_radar_match_embeddings':
        return Response.json([{id:'fr',text:'les facteurs'},{id:'en',text:'Postal strike'}]);
      case 'issue_trends_radar_model_grant': return Response.json(grant);
      case 'finish_trends_radar_match_embeddings': saved.push(...args.p_items); return Response.json(1);
      case 'plan_trends_radar_matches': return Response.json(3);
      case 'claim_trends_radar_match_reviews': return Response.json([pair]);
      case 'finish_trends_radar_match_reviews': return Response.json(1);
      default: assert.fail('unexpected request');
    }
  };
  const result = await handleMatching(request(),env,api,async ()=>vector);
  assert.equal(result.status,503);
  assert.deepEqual(await result.json(),{status:'partial',failed:['translate'],events:5,embedded:1,planned:3,reviewed:1});
  assert.deepEqual(saved.map(o=>o.id),['en']);
});

test('model decisions need matching source quotes, complete indices and completed responses', () => {
  assert.equal(validateReviews([pair],{decisions:[{...decision,articleEvidence:'Unseen article copy.'}]})[0].verdict,'unclear');
  assert.equal(validateReviews([pair],{decisions:[{...decision,trendEvidence:pair.summary}]})[0].verdict,'unclear');
  assert.throws(()=>validateReviews([pair,pair],{decisions:[decision,decision]}),/Invalid/);
  assert.throws(()=>validateReviews([pair],{decisions:[]}),/Missing/);
  assert.throws(()=>readCompletion({choices:[{finish_reason:'length'}]}),/Incomplete/);
  assert.throws(()=>readTranslations(['a','b'],{translations:[{index:0,text:'A'},{index:0,text:'A'}]}),/Invalid/);
});
