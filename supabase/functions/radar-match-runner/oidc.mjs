const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'trends-radar-semantic-runner';
const repository = 'ahilltob/trends-radar';
const workflow = repository + '/.github/workflows/match-headlines.yml@refs/heads/main';
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8',{fatal:true});

function fromBase64url(value) {
  if (!/^[\w-]+$/.test(value)) throw new Error('Invalid encoding.');
  return Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')), char=>char.charCodeAt(0));
}

export function createRunnerVerifier(fetchImpl=fetch, clock=Date.now) {
  let cached=[], loaded=0, pending;
  async function loadKeys() {
    const res = await fetchImpl(issuer+'/.well-known/jwks',{
      redirect:'error',signal:AbortSignal.timeout(6_000)
    });
    if (!res.ok) throw new Error('GitHub key set unavailable.');
    const {keys} = await res.json();
    if (!Array.isArray(keys) || !keys.length || keys.length>20) throw new Error('Invalid GitHub key set.');
    const accepted = keys.filter(k=>k.kty==='RSA' && (!k.use || k.use==='sig') && (!k.alg || k.alg==='RS256'));
    cached = await Promise.all(accepted.map(async key=>({kid:key.kid,
      key:await crypto.subtle.importKey('jwk',key,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify'])
    })));
    loaded=clock();
  }
  return async token=>{
    if (typeof token!=='string' || token.length>12000) throw new Error('Invalid token.');
    const fields=token.split('.');
    if (fields.length!==3) throw new Error('Invalid token.');
    const header=JSON.parse(decoder.decode(fromBase64url(fields[0])));
    if (header.alg!=='RS256' || typeof header.kid!=='string' || !header.kid || header.kid.length>200 || header.crit) {
      throw new Error('Invalid signing header.');
    }
    const age=clock()-loaded;
    if (!cached.length || age>=600000 || (age>30000 && !cached.some(k=>k.kid===header.kid))) {
      pending ??= loadKeys().finally(()=>{pending=undefined;});
      await pending;
    }
    const key=cached.find(k=>k.kid===header.kid)?.key;
    if (!key || !await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,fromBase64url(fields[2]),
      encoder.encode(fields[0]+'.'+fields[1]))) throw new Error('Invalid signature.');
    const c=JSON.parse(decoder.decode(fromBase64url(fields[1]))), now=clock()/1000;
    if (c.iss!==issuer || c.aud!==audience || !Number.isInteger(c.exp) || !Number.isInteger(c.iat) ||
        !Number.isInteger(c.nbf) || now>=c.exp || c.nbf>now+10 || c.iat>now+10 || c.exp<=c.iat ||
        c.exp-c.iat>900 || c.repository!==repository || c.repository_id!=='1484440239' ||
        c.repository_owner_id!=='71143264' || c.ref!=='refs/heads/main' || c.ref_type!=='branch' ||
        c.workflow_ref!==workflow || (c.job_workflow_ref && c.job_workflow_ref!==workflow) ||
        !['push','schedule','workflow_dispatch'].includes(c.event_name) ||
        !/^\d{1,20}$/.test(c.run_id) || !/^\d{1,10}$/.test(c.run_attempt)) {
      throw new Error('Ineligible workflow identity.');
    }
    return c.run_id+'.'+c.run_attempt;
  };
}
