import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import test from 'node:test';
import { createRadarServer } from '../server/main.mjs';
import { RadarStore } from '../server/store.mjs';

test('multi-day live reports stream intact across chunk and UTF-8 boundaries', async t => {
  const story = 'Montréal 🌉 '.repeat(350_000);
  const store = new RadarStore();
  store.load = async () => {};
  store.report = () => ({ topics: [{ id: 'example', title: story }] });
  const app = await createRadarServer({ env: {}, store });
  t.after(app.close);

  const chunks = [];
  const response = new Writable({
    write(chunk, encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); }
  });
  response.writeHead = code => assert.equal(code, 200);
  await app.handle({ method: 'GET', url: '/api/live', headers: {} }, response);
  const data = Buffer.concat(chunks);
  assert.ok(data.length > 4.5 * 1024 * 1024);
  assert.ok(chunks.length > 1);
  assert.equal(JSON.parse(data).topics[0].title, story);
});
