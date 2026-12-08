import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRadarServer } from '../server/main.mjs';
import { RadarStore, topicId } from '../server/store.mjs';

async function invoke(app, url, body) {
  const result = {};
  await app.handle({
    method:body ? 'POST' : 'GET', url, body,
    headers:{host:'radar.test', ...(body && {'content-type':'application/json'})}
  }, {
    setHeader() {},
    writeHead(status) { result.status = status; },
    end(value) { result.body = JSON.parse(value); }
  });
  return result;
}

for (const [first, oldEmpty] of [['Why?', false], ['posts', false], ['Why?', true]]) {
  const scenario = oldEmpty ? ' after an empty geotagged search' : ' on a new trend';
  test(first + scenario + ' reuses regional posts across a restart while research is disabled', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'radar-x-why-'));
    t.after(() => rm(directory, {recursive:true, force:true}));
    const observedAt = new Date(Date.now() - 3 * 60_000).toISOString();
    const createdAt = new Date(Date.parse(observedAt) - 60_000).toISOString();
    const title = '#StationUpdate';
    const id = topicId(title);
    const sample = {id:'12345', author:'Example reporter', username:'fixture', createdAt,
      text:'#StationUpdate The platform reopened after crews finished repairs.',
      url:'https://x.com/i/web/status/12345',
      place:{id:'geo-to',country_code:'CA',name:'Toronto',full_name:'Toronto, Ontario',place_type:'city'}};
    const fetchPosts = t.mock.fn(async () => [sample]);
    const options = {env:{X_PAID_COLLECTION_ENABLED:'true', X_BEARER_TOKEN:'test'},
      xClient:{fetchPosts}, googleLocations:[]};
    const store = new RadarStore(directory);
    await store.record({type:'feed', source:'x', locationId:'x-ca', time:observedAt, rows:[{title}]});
    if (oldEmpty) {
      const previousKey = 'live-episode_' + createHash('sha256')
        .update(JSON.stringify([id,'x-ca',observedAt])).digest('hex');
      await store.record({type:'x-posts', cacheKey:previousKey,
        time:new Date(Date.parse(observedAt) + 60_000).toISOString(), posts:[]});
    }
    const ask = app => invoke(app, '/api/ask', {question:'Why is this trending?',
      context:{mode:'live', source:'x', topicId:id, topicTitle:title, placeId:'CA', observedAt}});
    const posts = app => invoke(app, '/api/x/posts?' + new URLSearchParams({topic:id, placeId:'CA', observedAt}));
    let app = await createRadarServer({...options, store:new RadarStore(directory)});
    const before = await (first === 'Why?' ? ask(app) : posts(app));
    await app.close();
    app = await createRadarServer({...options, store:new RadarStore(directory)});
    t.after(() => app.close());
    const after = await (first === 'Why?' ? posts(app) : ask(app));
    const answer = await ask(app);
    assert.equal(before.status, 200);
    assert.equal(after.status, 200);
    assert.equal(fetchPosts.mock.callCount(), 1);
    const drawer = first === 'Why?' ? after.body : before.body;
    assert.deepEqual(drawer.posts.map(post => post.id), [sample.id]);
    if (first === 'Why?') assert.ok(before.body.sources.every(source => !source.url));
    assert.deepEqual(answer.body.sources.map(source => source.time), [observedAt]);
    assert.equal(answer.body.sources[0].url, undefined);
    assert.doesNotMatch(answer.body.answer, /platform reopened|sampled posts?|drove the ranking/i);
  });
}
