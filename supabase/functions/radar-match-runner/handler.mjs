import { createRunnerVerifier } from './oidc.mjs';

const authenticate = createRunnerVerifier();
const embeddingTag='multilingual-minilm-l12-v2:384:onnx-v1';
const reviewerTag='qwen3-4b-instruct-2507:q4km:evidence-v1';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const operations = new Map([
  ['sync',['sync_trends_radar_match_inputs',300]],
  ['plan',['plan_trends_radar_matches',64]],
  ['claimEmbeddings',['claim_trends_radar_match_embeddings',48]],
  ['finishEmbeddings',['finish_trends_radar_match_embeddings',48]],
  ['claimReviews',['claim_trends_radar_match_reviews',8]],
  ['finishReviews',['finish_trends_radar_match_reviews',8]]
]);
const bad = (status,message)=>Object.assign(new Error(message),{status});

async function readBody(request) {
  const ceiling=640*1024;
  if (Number(request.headers.get('content-length'))>ceiling) throw bad(413,'Batch too large.');
  if (request.headers.get('content-type')?.split(';')[0].trim()!=='application/json') throw bad(415,'Use JSON.');
  const reader=request.body?.getReader();
  if (!reader) throw bad(400,'Missing batch.');
  const chunks=[];
  let length=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    length+=value.byteLength;
    if (length>ceiling) { await reader.cancel(); throw bad(413,'Batch too large.'); }
    chunks.push(value);
  }
  const bytes=new Uint8Array(length);
  let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch {throw bad(400,'Invalid JSON.');}
}

const exactKeys=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));

function isDecision(row) {
  if (!exactKeys(row,['id','verdict','reason','articleEvidence','trendEvidence']) || !uuid.test(row.id) ||
      !['match','different','unclear'].includes(row.verdict) || typeof row.reason!=='string' ||
      !row.reason.trim() || row.reason.length>800) return false;
  return [row.articleEvidence,row.trendEvidence].every(q=>typeof q==='string' && q.length<=160 &&
    (row.verdict!=='match' || q.trim()));
}

async function leaseFor(run, lease) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(run+':'+lease.toLowerCase()));
  const h=Array.from(new Uint8Array(hash).slice(0,16),v=>v.toString(16).padStart(2,'0')).join('');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}

async function prepare(input,run) {
  const op=input?.operation, spec=operations.get(op);
  if (!spec) throw bad(400,'Unknown operation.');
  const [rpc,cap]=spec, finish=op.startsWith('finish'), leased=finish || op.startsWith('claim');
  const keys=['operation',finish?'items':'limit'];
  if (leased) keys.push('lease');
  if (!exactKeys(input,keys) || (leased && (typeof input.lease!=='string' || !uuid.test(input.lease)))) {
    throw bad(400,'Invalid operation parameters.');
  }
  const count=finish ? input.items?.length : input.limit;
  if (!Number.isInteger(count) || count<1 || count>cap) throw bad(400,'Invalid batch size.');
  const args={};
  if (leased) args.p_lease=await leaseFor(run,input.lease);
  if (op!=='sync') args.p_model=op.endsWith('Reviews') ? reviewerTag : embeddingTag;
  if (!finish) args.p_limit=count;
  else {
    if (!Array.isArray(input.items) || new Set(input.items.map(r=>r?.id)).size!==count) throw bad(400,'Invalid items.');
    const valid=op==='finishReviews' ? isDecision : row=>exactKeys(row,['id','embedding']) &&
      /^[ht]:[a-f0-9]{64}$/.test(row.id) && Array.isArray(row.embedding) && row.embedding.length===384 &&
      row.embedding.every(v=>Number.isFinite(v) && Math.abs(v)<=1.001) &&
      Math.abs(row.embedding.reduce((s,v)=>s+v*v,0)-1)<0.02;
    if (!input.items.every(valid)) throw bad(400,'Invalid results.');
    args.p_items=input.items;
  }
  return {op,rpc,args,count};
}

export async function handleRunner(request,env,fetchImpl=fetch,verify=authenticate) {
  const reply=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  if (request.method!=='POST') return reply(405,{error:'POST required.'});
  const identity=request.headers.get('x-radar-runner-identity');
  if (!identity) return reply(403,{error:'GitHub workflow authorization required.'});
  let run;
  try {run=await verify(identity);}
  catch {return reply(403,{error:'Invalid GitHub workflow identity.'});}
  try {
    const {op,rpc,args,count}=await prepare(await readBody(request),run);
    const key=env.SUPABASE_SERVICE_ROLE_KEY || JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default;
    if (!key || !env.SUPABASE_URL) throw Error('Missing DB settings.');
    const headers={apikey:key,'content-type':'application/json'};
    if (!key.startsWith('sb_secret_')) headers.Authorization='Bearer '+key;
    async function call(name,params) {
      const response=await fetchImpl(new URL('/rest/v1/rpc/'+name,env.SUPABASE_URL),{
        method:'POST',headers,body:JSON.stringify(params),redirect:'error',signal:AbortSignal.timeout(35_000)
      });
      if (!response.ok) { await response.body?.cancel(); throw Error('Database unavailable.'); }
      return response.json();
    }
    if (await call('reserve_trends_radar_runner',{p_run:run,p_op:op,p_units:count})!==true) {
      return reply(429,{error:'The workflow has reached its processing limit.'});
    }
    return reply(200,await call(rpc,args));
  } catch (e) {
    return reply(e.status||503,{error:e.status ? e.message : 'The matching database is temporarily unavailable.'});
  }
}
