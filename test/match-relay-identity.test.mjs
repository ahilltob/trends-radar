import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunnerVerifier } from '../supabase/functions/radar-match-runner/oidc.mjs';
import { handleRunner } from '../supabase/functions/radar-match-runner/handler.mjs';

test('a signed main-branch job can use the relay, and a different workflow cannot', async () => {
  const {publicKey,privateKey}=await crypto.subtle.generateKey({
    name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])
  },true,['sign','verify']);
  const key=await crypto.subtle.exportKey('jwk',publicKey);
  const now=1_800_000_000, repo='ahilltob/trends-radar';
  const claims={iss:'https://token.actions.githubusercontent.com',aud:'trends-radar-semantic-runner',
    exp:now+300,nbf:now-5,iat:now,repository:repo,repository_id:'1484440239',repository_owner_id:'71143264',
    ref:'refs/heads/main',ref_type:'branch',workflow_ref:repo+'/.github/workflows/match-headlines.yml@refs/heads/main',
    event_name:'schedule',run_id:'1234',run_attempt:'1'};
  const verify=createRunnerVerifier(async()=>Response.json({keys:[{...key,kid:'test-key'}]}),()=>now*1000);
  const part=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');
  async function token(extra={}) {
    const message=part({alg:'RS256',kid:'test-key'})+'.'+part({...claims,...extra});
    const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',privateKey,new TextEncoder().encode(message));
    return message+'.'+Buffer.from(signature).toString('base64url');
  }
  assert.equal(await verify(await token()),'1234.1');
  for (const change of [{workflow_ref:'other'}, {repository_id:'1'}, {event_name:'pull_request'}, {exp:now-1},
    {aud:'other-app'}, {ref:'refs/heads/dev'}]) {
    const jwt=await token(change);
    await assert.rejects(verify(jwt));
  }
});

test('a project API key on its own cannot start a matching operation', async () => {
  const request=new Request('https://example.test/radar-match-runner',{method:'POST',
    headers:{authorization:'Bearer public-project-key'},body:'{}'});
  const response=await handleRunner(request,{});
  assert.equal(response.status,403);
});
