import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRadarServer } from '../server/main.mjs';
import { fetchGoogleLocation } from '../server/google.mjs';
import { RadarStore } from '../server/store.mjs';

test('one-shot collection records usable journals without an HTTP server or paid X calls', async t => {
  // Keep both calls in one deterministic 15-minute interval.
  t.mock.timers.enable({ apis:['Date'], now:new Date('2026-12-05T16:06:00Z') });
  const directory = await mkdtemp(join(tmpdir(), 'radar-once-test-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const options = {
    env:{ GOOGLE_LIVE_ENABLED:'true' },
    googleLocations:[{id:'CA',geo:'CA',kind:'country'}, {id:'US',geo:'US',kind:'country'}],
    readGoogle:t.mock.fn(async place => {
      if (place.id==='US') throw new Error('Upstream unavailable.');
      return [{title:'Northern lights'}];
    })
  };
  const app = await createRadarServer({...options, store:new RadarStore(directory)});
  const cycle = await app.collectGoogleOnce();
  assert.equal(cycle.successfulLocations,1);
  assert.equal(cycle.failedLocations,1);
  assert.equal(app.server.listening,false);
  await app.close();
  const store = new RadarStore(directory);
  const reopened = await createRadarServer({...options, store});
  assert.deepEqual(await reopened.collectGoogleOnce(),{due:false});
  assert.equal(options.readGoogle.mock.calls.length,2);
  assert.equal(store.report().observations[0].title,'Northern lights');
  assert.equal(store.health.google.get('US').state,'error');
  assert.equal(store.cycles.x,null);
  await reopened.close();
});

test('the live Google fetch rejects regional XML without a confirmed matching geography', async () => {
  const fetch = async () => new Response('<rss><channel/></rss>',{status:200});
  await assert.rejects(fetchGoogleLocation({geo:'CA-ON',kind:'province'}, fetch),/did not confirm/);
  assert.deepEqual(await fetchGoogleLocation({geo:'CA',kind:'country'}, fetch),[]);
});
