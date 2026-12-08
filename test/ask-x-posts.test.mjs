import test from 'node:test';
import assert from 'node:assert/strict';
import { sendAsk } from '../server/ask-api.mjs';
import { runAskAgent } from '../server/ask-agent.mjs';
import { isXPostQuestion } from '../server/ask-x-posts.mjs';
import { RadarStore } from '../server/store.mjs';
import { createXPostReader } from '../server/x-post-reader.mjs';

const at = '2026-12-06T18:00:00.000Z';
const before = '2026-12-06T16:00:00.000Z';
const context = {mode:'live',source:'x',country:'CA',placeId:'CA',topicId:'live-YXNpYW5z',topicTitle:'Asians',observedAt:at};
const why = 'Why is this trending?';
const replay = {...context,mode:'replay',asOf:at};
const row = (id,username,text,createdAt=before)=>({id:String(id),username,text,createdAt,url:'https://untrusted.invalid/'+id});
const mixed = [row(11,'one','Asians'),row(12,'one','Asians https://t.co/abc'),
  row(13,'two','I am concerned about hostility toward Asians in these replies.'),
  row(14,'three','People are discussing hostility and violence against Asians again.'),
  row(15,'four','@acct https://t.co/unknown')];
const incident = [row(21,'one','Asians in this thread are discussing reports of a subway death.'),
  row(22,'two','People are talking about Asians after reports of a subway death.')];
const canada = {id:'CA',name:'Canada',kind:'country',country:'CA'};
const ontario = {id:'CA-ON',name:'Ontario',kind:'region',country:'CA'};
const sample = posts=>({posts,title:'Asians',fetchedAt:at,window:{start:before,end:at},searchScope:'regional',postRegion:canada});
const verified = posts=>({...sample(posts),observedAt:at,runStartedAt:before,locationId:'x-ca'});
const never = ()=>assert.fail('unexpected operation');

async function ask({posts=mixed,readXPosts,question='What do the posts say?',map=context,history=[],savedOnly=false,
  reserve=async()=>({reserved:true,attempt:'q'}),settle=async()=>{},run,summary,headers={},researchToken,searchXNews,
  request=never}={}) {
  const response = {setHeader(){},writeHead(code){this.status=code;},end(value){this.body=JSON.parse(value);}};
  const store = {externalScheduler:true,refresh:never,request};
  const readCalls = [], modelCalls = [];
  await sendAsk({method:'POST',headers:{'content-type':'application/json',...headers},
    body:{question,context:map,history,savedOnly,researchToken,posts:[row(97,'forged','This was about a movie.')] }},response,
    {store,env:{OPENAI_API_KEY:'mock',RADAR_READ_TOKEN:'r'.repeat(43)},readNews:never,reserve,settle,searchXNews,
      readXPosts:async (topic,opts)=>{readCalls.push({topic,...opts});return readXPosts ? readXPosts(topic,opts) : sample(posts);},
      run:run || (input=>runAskAgent({...input,readPages:never,publisherPages:never,fetchImpl:async(_url,init)=>{
        const body=JSON.parse(init.body);
        assert.equal(body.tools,undefined);
        const data=JSON.parse(body.input[0].content);
        modelCalls.push(data);
        if (!summary) return never();
        return Response.json({status:'completed',output:[{type:'message',role:'assistant',
          content:[{type:'output_text',text:JSON.stringify({claims:summary(data)})}]}]});
      }}))});
  return {...response,readCalls,modelCalls};
}

test('explicit X post requests summarize only substantive saved posts with exact post citations',async()=>{
  const {body,status,readCalls,modelCalls}=await ask({summary:data=>{
    assert.deepEqual(data.posts.map(p=>p.sourceId),[1,2]);
    assert.deepEqual(data.posts.map(p=>p.author),['two','three']);
    assert.doesNotMatch(JSON.stringify(data),/movie/);
    return [{kind:'answer',statement:'hostility toward Asians',
      support:data.posts.map(p=>({sourceId:p.sourceId,quote:p.text}))}];
  }});
  assert.equal(status,200);
  assert.equal(readCalls[0].topic,context.topicId);
  assert.equal(readCalls[0].placeId,'CA');
  assert.equal(readCalls[0].observedAt,at);
  assert.equal(readCalls[0].savedOnly,false);
  assert.equal(modelCalls.length,1);
  assert.match(body.answer,/Two sampled posts discuss hostility toward Asians\. \[1\] \[2\]/);
  assert.match(body.answer,/5 matching posts/);
  assert.doesNotMatch(body.answer,/drove the ranking/);
  assert.doesNotMatch(body.answer,/movie|subway|death/i);
  assert.equal(body.evidenceType,'x_posts');
  assert.deepEqual(body.sources.map(s=>s.url),['https://x.com/i/web/status/13','https://x.com/i/web/status/14']);
});

test('an optional public X Why trace limits the response to this request and allowlisted diagnostic fields',async()=>{
  const headers={prefer:'return=representation, include-research-trace'};
  const record={stage:'source_check',query:'hidden query',providerResponse:'private provider output',
    candidates:[
      {url:'https://news.example.org/dispatch?token=secret#context',title:'Public bulletin',excerpt:'private excerpt'},
      {url:'https://user:password@news.example.org/',title:'Secret'},
      {url:'https://x.com/i/web/status/123',title:'Raw post text'}],
    opened:[{url:'https://news.example.org/dispatch',title:'Public bulletin',headers:{authorization:'secret'}}],
    claims:[{kind:'reported_context',statement:'Council members began voting.',reason:'accepted',
      reasoning:'private reasoning',quote:'private source quote',support:[{sourceId:1,passageId:2,quote:'unverified text'}]}]};
  const finish={mode:'ai',researchStatus:'context',sources:[],answer:'Council members began voting.'};
  const run=async input=>{
    input.traceXResearch?.(record);
    return finish;
  };
  const scoped={question:why,readXPosts:async()=>verified([]),run};
  const trace=(await ask({...scoped,headers})).body.researchTrace;
  assert.deepEqual(trace,[{stage:'source_check',
    candidates:[{url:'https://news.example.org/dispatch',title:'Public bulletin'}],
    opened:[{url:'https://news.example.org/dispatch',title:'Public bulletin'}],
    claims:[{kind:'reported_context',statement:'Council members began voting.',reason:'accepted',support:[{sourceId:1,passageId:2}]}]}]);
  assert.equal((await ask(scoped)).body.researchTrace,undefined);
  for (const other of [{question:'What do the posts say?',readXPosts:async()=>verified(mixed)},{map:replay},{savedOnly:true}]) {
    assert.equal((await ask({...scoped,headers,...other,run:async input=>{
      assert.equal(input.traceXResearch,undefined);return finish;
    }})).body.researchTrace,undefined);
  }
});

test('a specific incident is reported as discussion when two independent posts explicitly mention it',async()=>{
  const {body}=await ask({posts:incident,summary:({posts})=>[{kind:'answer',statement:'reports of a subway death',
    support:posts.map(post=>({sourceId:post.sourceId,quote:'reports of a subway death'}))}]});
  assert.match(body.answer,/Two sampled posts discuss reports of a subway death/);
  assert.equal(body.sources.length,2);
});

test('unavailable synthesis still provides direct excerpts for the same server-provided posts',async()=>{
  const {body,modelCalls,readCalls}=await ask({reserve:async()=>({reserved:false,reason:'limit'})});
  assert.equal(modelCalls.length,0);
  assert.equal(readCalls[0].savedOnly,false);
  assert.equal(body.mode,'saved');
  assert.equal(body.sources.length,2);
  assert.match(body.answer,/I am concerned about hostility/);
  assert.doesNotMatch(body.answer,/movie/);
  assert.match(body.notice,/allowance/);
});

test('follow-ups re-read the same feed window and reject invented supporting passages',async()=>{
  const {body,readCalls,modelCalls}=await ask({question:'Was this about a man dying on a subway?',
    history:[{role:'user',content:why},{role:'assistant',content:'An unsupported earlier answer.'}],
    summary:()=>[{kind:'answer',statement:'reports of a subway death',support:[{sourceId:1,quote:'a fake quotation about a man on the subway'}]}]});
  assert.equal(modelCalls.length,1);
  assert.equal(readCalls[0].observedAt,at);
  assert.match(body.answer,/couldn’t verify an answer/);
  assert.doesNotMatch(body.answer,/subway|death|movie/);
});

test('an authentic quote cannot support invented names, numbers or concrete details',async()=>{
  for (const invented of ['hostility toward Asians in the movie Kai Monroe','hostility in New York',
    'hostility toward 34 people','hostility following a subway death']) {
    const {body}=await ask({summary:({posts})=>[{kind:'answer',statement:invented,support:[{sourceId:1,quote:posts[0].text}]}]});
    assert.equal(body.mode,'saved');
    assert.doesNotMatch(body.answer,/Kai Monroe|New York|34 people|subway death|movie/);
    assert.match(body.answer,/I am concerned about hostility/);
  }
});

for (const settings of [{map:replay},{savedOnly:true}]) {
  test((settings.savedOnly?'Saved-only':'Replay')+' Why cites the saved ranking without citing or quoting posts',async()=>{
    const {body,status,modelCalls,readCalls} = await ask({question:why,...settings,reserve:never,
      readXPosts:async()=>({...verified(incident),rank:2})});
    assert.equal(status,200);
    assert.equal(readCalls[0].savedOnly,true);
    assert.equal(modelCalls.length,0);
    assert.equal(body.sources.length,1);
    assert.equal(body.sources[0].time,at);
    assert.equal(body.sources[0].source,'x');
    assert.equal(body.sources[0].url,undefined);
    assert.doesNotMatch(body.answer,/sampled posts?|subway|wrote|drove the ranking/i);
  });
}

test('Replay Why can cite a saved publisher headline from outside the region that was known by the snapshot',async()=>{
  const later = '2026-12-06T18:30:00.000Z';
  const article = {outletId:'cbc-news',title:'Asians hold a vigil in New York',url:'https://www.cbc.ca/news/vigil',
    firstSeenAt:before,publishedAt:before,publicationKnownAt:before};
  const headlines = [article,
    {...article,title:'Asians discuss later coverage',url:'https://www.cbc.ca/news/after',firstSeenAt:later},
    {...article,title:'Asians publication scheduled for later',url:'https://www.cbc.ca/news/future',publishedAt:later}];
  const {body,status}=await ask({question:why,map:{...replay,topicTitle:'Forged movie title',asOf:later},
    readXPosts:async()=>verified(incident),reserve:never,
    request:async path=>{
      assert.equal(path,'rpc/read_trends_radar_ask_news');
      return Response.json({headlines});
    }});
  assert.equal(status,200);
  assert.match(body.answer,/Asians hold a vigil in New York/);
  assert.deepEqual(body.sources.map(source=>source.url).filter(Boolean),[article.url]);
  assert.doesNotMatch(body.answer,/later|subway|Forged|sampled post/i);
});

test('explicit post requests with empty, missing, and unavailable samples never call AI or web research',async()=>{
  assert.match((await ask({posts:[],reserve:never})).body.answer,/no matching posts/);
  assert.match((await ask({readXPosts:async()=>{throw Object.assign(new Error(),{status:404});},reserve:never})).body.answer,/selected X feed/);
  assert.match((await ask({readXPosts:async()=>{throw new Error('private service detail');},reserve:never})).body.answer,/temporarily unavailable/);
  const {body}=await ask({posts:mixed.slice(0,2),reserve:never});
  assert.match(body.answer,/only brief mentions/);
  assert.equal(body.sources.length,2);
});

test('an empty verified X search cites its feed and time window and distinguishes saved-only misses',async()=>{
  const map = {...context,topicId:'live-c2t5IHRyYWlu',topicTitle:'Untrusted title',placeName:'Untrusted place'};
  const batch = {...sample([]),title:'SkyTrain', locationId:'x-ca', observedAt:at, rank:3};
  const {body} = await ask({map,readXPosts:async()=>batch,reserve:never});
  assert.match(body.answer,/Canada X feed listed “SkyTrain” at #3/);
  assert.match(body.answer,/no matching.*Canada/i);
  assert.match(body.answer,/Dec 6.*11:00.*ET to Dec 6.*1:00.*ET/i);
  assert.doesNotMatch(body.answer,/untrusted/i);
  assert.deepEqual(body.sources,[{title:'SkyTrain · Canada · X', topicId:map.topicId, placeId:'CA', source:'x', time:at}]);

  const miss = await ask({map:{...map,mode:'replay',asOf:at},reserve:never,
    readXPosts:async()=>({...batch,rank:null,posts:mixed,fetchedAt:'2026-12-07T12:00:00Z'})});
  assert.match(miss.body.answer,/listed “SkyTrain” on/);
  assert.match(miss.body.answer,/by the selected replay time/);
  assert.doesNotMatch(miss.body.answer,/#3|no matching|public posts|Untrusted/);
  assert.equal(miss.body.sources.length,1);
});

test('an Ontario selection suppresses legacy worldwide, two-country, and Canada-only batches',async()=>{
  for (const scope of ['public','geotagged-ca-us','regional']) {
    const answer = await ask({map:{...context,postPlaceId:'CA-ON'},savedOnly:true,reserve:never,
      readXPosts:async()=>({...verified(mixed),searchScope:scope})});
    assert.equal(answer.readCalls[0].postPlaceId,'CA-ON');
    assert.ok(answer.body.sources.every(source=>!source.url));
    assert.doesNotMatch(answer.body.answer,/wrote|hostility|no matching|subway/);
  }
});

test('saved-only and replay requests ask the shared reader for archived posts only',async()=>{
  const saved=await ask({question:why,savedOnly:true,reserve:never});
  assert.equal(saved.readCalls[0].savedOnly,true);
  assert.equal(saved.modelCalls.length,0);
  const {body,readCalls}=await ask({question:why,map:replay,readXPosts:async()=>({...sample(mixed),fetchedAt:'2026-12-06T20:00:00.000Z'}),reserve:never});
  assert.equal(readCalls[0].savedOnly,true);
  assert.equal(readCalls[0].asOf,at);
  assert.match(body.answer,/by the selected replay time/);
  assert.deepEqual(body.sources,[]);
  const future=await ask({map:replay,posts:[row(30,'new','This is a late post using the keyword.','2026-12-07T16:00:00Z')],reserve:never});
  assert.deepEqual(future.body.sources,[]);
});

test('cross-site requests and invalid times are rejected before any X lookup',async()=>{
  for (const args of [{map:{...context,observedAt:'bad timestamp'}},{headers:{origin:'https://other.example',host:'map.example'}},
    {headers:{'sec-fetch-site':'cross-site'}}]) {
    const result=await ask({...args,reserve:never});
    assert.ok([400,403].includes(result.status));
    assert.equal(result.readCalls.length,0);
  }
});

test('post intent leaves Google, other named topics, and map-only questions on their existing path',()=>{
  for (const [question,map] of [[why,{...context,source:'google'}],['Why is another subject trending?',context],
    ['When was this first seen?',context],['Where does this rank?',context]]) {
    assert.equal(isXPostQuestion({context:map,question,history:[{role:'user',content:why}]}),false);
  }
});

test('live Why starts research for a verified episode with relevant posts, brief mentions or an empty search',async()=>{
  for (const posts of [mixed,mixed.slice(0,2),[]]) {
    let researched;
    const result=await ask({question:why,readXPosts:async()=>verified(posts),
      run:async input=>{
        researched=input;
        return {mode:'ai',evidenceType:'x_research',answer:'Researched',sources:[]};
      }});
    assert.equal(result.status,200);
    assert.equal(result.readCalls.length,1);
    assert.equal(result.readCalls[0].savedOnly,true);
    assert.equal(researched.researchXWhy,true);
    assert.equal(researched.postSample.observation.runStartedAt,before);
    assert.deepEqual(researched.postSample.posts.map(post=>post.id),posts.map(post=>post.id));
    assert.equal(result.body.evidenceType,'x_research');
  }
});

test('Why can use X News and then load one regional batch for the verified snapshot on its first click',async()=>{
  const calls=[];
  const result=await ask({question:why,map:{...context,postPlaceId:'CA-ON',observedAt:null},
    reserve:async()=>{calls.push('reserve');return {reserved:true,attempt:'q'};},
    readXPosts:async(_topic,opts)=>{
      assert.equal(opts.placeId,'CA');
      assert.equal(opts.postPlaceId,'CA-ON');
      calls.push(opts.savedOnly ? 'cache' : 'posts');
      if (!opts.savedOnly) assert.equal(opts.observedAt,at);
      return {...verified(opts.savedOnly?[]:incident),postRegion:ontario,fetchedAt:opts.savedOnly?null:at};
    },
    searchXNews:async()=>{calls.push('news');return {status:'empty',stories:[]};},
    run:async ({postSample,searchXNews,loadRegionalPosts})=>{
      assert.equal(postSample.observation.title,'Asians');
      await searchXNews({topic:postSample.observation.title,observedAt:postSample.observation.observedAt});
      const [first,second]=await Promise.all([loadRegionalPosts(),loadRegionalPosts()]);
      assert.equal(first.postRegion.id,'CA-ON');
      assert.deepEqual(first.posts.map(post=>post.id),incident.map(post=>post.id));
      assert.deepEqual(second,first);
      return {mode:'ai',researchStatus:'inconclusive',partial:true,answer:'Unverified',sources:[]};
    }});
  assert.deepEqual(calls,['cache','reserve','news','posts']);
  assert.deepEqual(result.body.sources.map(source=>source.time),[at]);
  assert.equal(result.body.sources[0].url,undefined);
  assert.doesNotMatch(result.body.answer,/post|sample|drove the ranking/i);
});

test('an AI budget refusal cannot start either paid X request for Why',async()=>{
  const result=await ask({question:why,readXPosts:async (_topic,{savedOnly})=>{
    assert.equal(savedOnly,true);
    return {...verified([]),fetchedAt:null};
  },reserve:async()=>({reserved:false,reason:'limit'}),run:never,searchXNews:never});
  assert.deepEqual(result.readCalls.map(read=>read.savedOnly),[true]);
  assert.match(result.body.notice,/allowance/);
  assert.doesNotMatch(result.body.answer,/no matching/i);
});

test('a failed X search retains the verified episode for Why without repeating the paid X call',async t=>{
  const store=new RadarStore();
  store.apply({type:'feed',source:'x',locationId:'x-ca',time:at,rows:[{title:'Asians'}]});
  const fetchPosts=t.mock.fn(async()=>{throw new Error('private upstream detail');});
  const readXPosts=createXPostReader({store,
    env:{X_PAID_COLLECTION_ENABLED:'true',X_BEARER_TOKEN:'fixture'},xClient:{fetchPosts},
    now:()=>Date.parse(at)+90000});
  let evidence;
  const result=await ask({question:why,map:{...context,topicTitle:'Untrusted subject'},readXPosts,
    run:async input=>{
      evidence=await input.loadRegionalPosts();
      return {mode:'ai',evidenceType:'x_research',answer:'Researched',sources:[]};
    }});
  assert.equal(result.status,200);
  assert.equal(fetchPosts.mock.callCount(),1);
  assert.equal(evidence.unavailable,true);
  assert.deepEqual(evidence.posts,[]);
  assert.equal(evidence.observation.title,'Asians');
  assert.equal(evidence.observation.observedAt,at);
});

test('an unverified X Why and a blocked research budget give an honest, linked response without tweet excerpts',async()=>{
  const missing=await ask({question:why,readXPosts:async()=>{throw Object.assign(new Error(),{status:404});},reserve:never});
  assert.equal(missing.status,200);
  assert.match(missing.body.answer,/find this trend in the selected X feed/);
  const {body}=await ask({question:why,readXPosts:async()=>verified(mixed),reserve:async()=>({reserved:false,reason:'limit'}),run:never});
  assert.equal(body.evidenceType,'x_research');
  assert.equal(body.researchStatus,'inconclusive');
  assert.match(body.answer,/couldn't verify what prompted/);
  assert.match(body.answer,/Canada X feed/);
  assert.doesNotMatch(body.answer,/wrote|concerned about hostility/);
  assert.deepEqual(body.sources.map(source=>source.time),[at]);
  assert.equal(body.sources[0].url,undefined);
  assert.match(body.notice,/monthly AI allowance/);
});

test('when research finds no supported claims, Why still cites the verified snapshot',async()=>{
  const {body}=await ask({question:why,readXPosts:async()=>verified([]),
    run:async()=>({mode:'ai',evidenceType:'x_research',researchStatus:'inconclusive',partial:true,answer:'No trigger',sources:[]})});
  assert.equal(body.mode,'ai');
  assert.equal(body.researchStatus,'inconclusive');
  assert.match(body.answer,/Canada X feed/);
  assert.doesNotMatch(body.answer,/posts?|sample/i);
  assert.equal(body.sources[0].time,at);
});

test('a factual follow-up can use authenticated publisher passages for the same X snapshot',async()=>{
  const evidence={topic:'Asians',articles:[{url:'https://metro.example/report',title:'Event report',
    publishedAt:before,excerpt:'The event report describes the planned station closure.'}]};
  const first=await ask({question:why,readXPosts:async()=>verified(mixed),
    run:async()=>({mode:'ai',answer:'A report explains the event.',sources:[],researchContext:evidence})});
  assert.ok(first.body.researchToken);
  const followup={question:'What happened?',researchToken:first.body.researchToken,history:[{role:'user',content:why}]};
  let observed;
  const run=async input=>{observed=input;return {mode:'ai',answer:'A follow-up',sources:[]};};
  const next=await ask({...followup,run});
  assert.equal(next.readCalls.length,0);
  assert.deepEqual(observed.priorResearch,evidence);
  assert.equal(observed.postSample,null);
  await ask({...followup,map:{...context,observedAt:before},run});
  assert.equal(observed.priorResearch,undefined);
  await ask({...followup,map:{...context,postPlaceId:'CA-ON'},run});
  assert.equal(observed.priorResearch,undefined);
  const explicit=await ask({...followup,question:'What do the tweets say?',run});
  assert.equal(explicit.readCalls.length,1);
  assert.equal(observed.researchXWhy,false);
});
