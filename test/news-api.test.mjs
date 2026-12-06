import assert from 'node:assert/strict';
import test from 'node:test';
import { newsWindow, sendNews } from '../server/news-api.mjs';
import news from '../api/news.js';
import { topicId } from '../server/store.mjs';

test('news day uses Toronto midnight, including 23- and 25-hour dates', () => {
  const cases = [
    ['2026-03-08','2026-03-08T05:00:00.000Z','2026-03-09T04:00:00.000Z'],
    ['2026-11-01','2026-11-01T04:00:00.000Z','2026-11-02T05:00:00.000Z'],
    ['2026-12-01','2026-12-01T05:00:00.000Z','2026-12-02T05:00:00.000Z']
  ];
  for (const [date,from,to] of cases) assert.deepEqual(newsWindow(new URLSearchParams({date})), {date,from,to});
  assert.equal(newsWindow(new URLSearchParams(), new Date('2026-12-06T00:30:00Z')).date,'2026-12-05');
  for (const q of ['date=2026-02-30','date=nonsense','from=2026-12-01','from=x&to=y',
    'from=2026-12-01T00:00Z&to=2026-12-09T00:00Z','date=2026-12-01&to=2026-12-01T00:00Z']) {
    assert.equal(newsWindow(new URLSearchParams(q)), null);
  }
  assert.deepEqual(newsWindow(new URLSearchParams({from:'2026-12-01T08:00:00-05:00',to:'2026-12-01T14:00Z'})),
    {date:null,from:'2026-12-01T13:00:00.000Z',to:'2026-12-01T14:00:00.000Z'});
});

function res() {
  return {setHeader(){}, writeHead(code){this.code=code;}, end(body){this.body=body && JSON.parse(body);}};
}

test('invalid windows and unsupported methods do not read news', async () => {
  for (const [method,url,error] of [['GET','/api/news?date=hi',400],['POST','/api/news',405]]) {
    const response=res();
    const read=() => { throw new Error('unexpected read'); };
    await sendNews({method,url},response,read);
    assert.equal(response.code,error);
  }
});

test('outlet summaries only include sources in the active catalog', async () => {
  const response=res();
  const current={outletId:'stateline',latestPublishedAt:null,latestHeadline:null};
  await sendNews({method:'GET',url:'/api/news'},response,async()=>({
    headlines:[],truncated:false,status:[current,{outletId:'retired',latestHeadline:{title:'Archived'}}]
  }));
  assert.equal(response.code,200);
  assert.deepEqual(response.body.status,[current]);
});

test('saved review evidence is paired with the map topic ID', async () => {
  const response=res();
  const review={source:'x',topicTitle:'#NorthernLights',verdict:'match',
    articleEvidence:'aurora borealis',trendEvidence:'#NorthernLights',reason:'Two names for the same phenomenon.'};
  await sendNews({method:'GET',url:'/api/news'},response,async()=>({
    headlines:[{id:'saved',summary:'An aurora borealis',matchReviews:[review]}, {id:'legacy'}],status:[]
  }));
  assert.equal(response.code,200);
  assert.deepEqual(response.body.headlines,[{id:'saved',summary:'An aurora borealis',
    matchReviews:[{...review,topicId:topicId('Northern lights')}]}, {id:'legacy'}]);
});

test('Canadian and U.S. outlet metadata reaches the headline board with publisher credits', async () => {
  const response=res();
  await sendNews({method:'GET',url:'/api/news'},response,async()=>({headlines:[],status:[],truncated:false}));
  const catalog=new Map(response.body.outlets.map(outlet=>[outlet.id,outlet]));
  for (const [id,country,name,creditHosts] of [
    ['cbc-news','CA','CBC News',['cbc.ca']],
    ['ctv-news','CA','CTV News',['bellmedia.ca']],
    ['global-news','CA','Global News',['globalnews.ca']],
    ['radio-canada','CA','ICI Radio-Canada',['cbc.radio-canada.ca']],
    ['la-presse','CA','La Presse',['info.lapresse.ca']],
    ['rabble','CA','rabble.ca',['rabble.ca','creativecommons.org']],
    ['energy-mix','CA','The Energy Mix',['theenergymix.com']],
    ['techcrunch','US','TechCrunch',['techcrunch.com']],
    ['michigan-advance','US','Michigan Advance',['michiganadvance.com','statesnewsroom.com','creativecommons.org']]
  ]) {
    const outlet=catalog.get(id);
    assert.ok(outlet,id);
    assert.equal(outlet.country,country);
    assert.equal(outlet.name,name);
    assert.ok(outlet.credit.trim(),id);
    const link=new URL(outlet.licenseUrl);
    assert.equal(link.protocol,'https:');
    assert.ok(creditHosts.includes(link.hostname.replace(/^www\./,'')),id);
  }
});

test('hosted news reads saved metadata directly without loading maps or contacting publishers', async t => {
  for (const [key,value] of Object.entries({SUPABASE_URL:'https://radar.example',
    SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',RADAR_READ_TOKEN:'r'.repeat(43)})) {
    const prior=process.env[key]; process.env[key]=value;
    t.after(()=>{if(prior===undefined) delete process.env[key]; else process.env[key]=prior;});
  }
  const read=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(String(url),'https://radar.example/rest/v1/rpc/read_trends_radar_news');
    assert.equal(new Headers(options.headers).get('x-radar-read-token'),'r'.repeat(43));
    assert.deepEqual(JSON.parse(options.body), {p_from:'2026-12-01T05:00:00.000Z',p_to:'2026-12-02T05:00:00.000Z'});
    return Response.json({headlines:[],status:[],truncated:false});
  });
  const response=res();
  await news({method:'GET',url:'/api/news?date=2026-12-01'},response);
  assert.equal(response.code,200);
  assert.equal(response.body.mode,'live');
  assert.ok(response.body.outlets.length);
  assert.equal(read.mock.callCount(),1);
});
