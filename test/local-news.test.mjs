import assert from 'node:assert/strict';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalNews } from '../server/local-news.mjs';

async function dataDirectory(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'radar-headlines-'));
  t.after(async () => {
    for (const name of await readdir(dir)) await unlink(path.join(dir, name));
    await rmdir(dir);
  });
  return dir;
}

const from = '2026-12-01T00:00:00.000Z';
const to = '2026-12-02T00:00:00.000Z';
const captured = '2026-12-01T13:30:00.000Z';

test('local headlines persist across restarts and independent outlet failures', async t => {
  const directory = await dataDirectory(t);
  const outlets = [{id:'alpha'}, {id:'beta'}];
  let at = captured, attempt = 0;
  const readOutlet = t.mock.fn(async outlet => {
    if (outlet.id === 'beta') return [];
    if (attempt === 1) throw new Error('Upstream returned 503');
    return [
      {title:attempt ? 'Revised headline' : 'Original headline', url:'https://example.org/a', publishedAt:from},
      {title:'Unstamped headline', url:'https://example.org/b', publishedAt:null},
      {title:'Following day', url:'https://example.org/c', publishedAt:to}
    ];
  });
  const local = createLocalNews({directory, enabled:true, outlets, readOutlet, now:() => new Date(at)});
  await Promise.all([local.collect(), local.collect()]);
  assert.equal(readOutlet.mock.callCount(), 2);
  const initial = await local.read(from, to);
  assert.deepEqual(initial.headlines.map(h => h.title), ['Unstamped headline','Original headline']);
  assert.equal(initial.headlines[0].publishedAt, null);
  assert.equal(initial.headlines[0].firstSeenAt, captured);
  assert.match(initial.headlines[0].id, /^[0-9a-f]{64}$/);
  assert.equal(initial.status[0].latestPublishedAt, from);
  assert.deepEqual(initial.status[0].latestHeadline, {...initial.headlines[1]});
  assert.equal(initial.status[1].latestHeadline, null);
  // A quiet day can point back to the latest publication. Undated and future
  // items do not displace it, even when collection succeeded more recently.
  const quiet = await local.read('2026-11-29T00:00:00.000Z','2026-11-30T00:00:00.000Z');
  assert.equal(quiet.headlines.length, 0);
  assert.deepEqual(quiet.status,initial.status);
  at = '2026-12-01T13:45:00.000Z'; attempt++;
  await local.collect();
  const failed = await local.read(from, to);
  assert.deepEqual(failed.headlines, initial.headlines);
  assert.equal(failed.status[0].error, 'Upstream returned 503');
  assert.deepEqual(failed.status[0].latestHeadline,initial.status[0].latestHeadline);
  assert.equal(failed.status[0].lastAttemptAt, at);
  assert.equal(failed.status[0].lastSuccessAt, captured);
  assert.equal(failed.status[1].lastSuccessAt, at);
  at = '2026-12-01T14:00:00.000Z'; attempt++;
  await local.collect();
  await local.close();

  const reopened = createLocalNews({directory, enabled:false, outlets, readOutlet});
  reopened.start();
  await reopened.collect();
  const final = await reopened.read(from, to);
  await reopened.close();
  assert.equal(readOutlet.mock.callCount(), 6);
  assert.deepEqual(final.headlines, initial.headlines);
  assert.equal(final.status[0].error, null);
  assert.equal(final.status[0].lastSuccessAt, at);
});

test('a fresh disabled news store creates no archive or network requests', async t => {
  const directory = await dataDirectory(t);
  const readOutlet = t.mock.fn();
  const local = createLocalNews({directory, enabled:false, outlets:[{id:'alpha'}], readOutlet});
  local.start();
  await local.collect();
  assert.deepEqual(await local.read(from, to), {headlines:[],status:[],truncated:false});
  await local.close();
  assert.equal(readOutlet.mock.callCount(), 0);
  assert.deepEqual(await readdir(directory), []);
});

test('CTV reuses verified dates after restart and fills an undated headline without changing its history', async t => {
  const directory = await dataDirectory(t);
  const outlet = {id:'ctv-news'};
  const url = 'https://www.ctvnews.ca/canada/article/example/';
  const known = [];
  const original = '2026-12-01T11:12:13.456Z';
  let at = captured, date = null;
  const readOutlet = async (_outlet, _fetch, lookup) => {
    known.push(await lookup(outlet.id, [url, url+'absent']));
    return [{title:date ? 'Updated headline' : 'First headline', url, publishedAt:date,
      summary:date === original ? 'First available summary' : date ? 'Edited summary' : null}];
  };
  const options = {directory,enabled:true,outlets:[outlet],readOutlet,now:() => new Date(at)};
  const first = createLocalNews(options);
  try {
    await first.collect();
    at = '2026-12-01T14:00:00Z'; date = original;
    await first.collect();
  } finally { await first.close(); }
  const reopened = createLocalNews(options);
  try {
    at = '2026-12-01T14:15:00Z'; date = at;
    await reopened.collect();
    assert.deepEqual(known, [{},{},{[url]:original}]);
    const {headlines} = await reopened.read(from,to);
    assert.equal(headlines[0].title,'First headline');
    assert.equal(headlines[0].firstSeenAt,captured);
    assert.equal(headlines[0].publishedAt,original);
    assert.equal(headlines[0].summary,'First available summary');
  } finally { await reopened.close(); }
});

test('ABC metadata expires after seven days across failed polls and offline restarts', async t => {
  const directory = await dataDirectory(t);
  const outlets = [{id:'abc-news'}, {id:'stateline'}];
  const oldest = '2026-11-25T13:30:00.000Z';
  const readRange = ['2026-11-25T00:00:00.000Z', to];
  let at = captured, fail = false;
  const readOutlet = async outlet => {
    if (outlet.id === 'stateline') return [{title:'Archived',url:'https://stateline.org/a',publishedAt:oldest,author:'An author'}];
    if (fail) throw new Error('Publisher unavailable');
    return [
      {title:'Six days old',url:'https://abcnews.com/six',publishedAt:oldest,author:'ABC author'},
      {title:'Unknown date',url:'https://abcnews.com/unknown',publishedAt:null},
      {title:'Too old at ingestion',url:'https://abcnews.com/old',publishedAt:'2026-11-24T13:30:00.000Z'}
    ];
  };
  const options = {directory,outlets,readOutlet,now:() => new Date(at)};
  const local = createLocalNews({...options,enabled:true});
  await local.collect();
  const first = await local.read(...readRange);
  assert.equal(first.headlines.length, 3);
  assert.equal(first.headlines.find(h => h.title === 'Six days old').author, 'ABC author');
  assert.equal(first.headlines.find(h => h.title === 'Unknown date').author, null);

  at = '2026-12-02T13:30:00.000Z'; fail = true;
  await local.collect();
  await local.close();
  const {DatabaseSync} = await import('node:sqlite');
  const inspection = new DatabaseSync(path.join(directory, 'headlines.sqlite'));
  assert.equal(inspection.prepare('select count(*) as n from headlines').get().n, 2);
  inspection.close();

  at = '2026-12-08T13:30:00.000Z';
  const offline = createLocalNews({...options,enabled:false});
  const historical = await offline.read(...readRange);
  assert.deepEqual(historical.headlines.map(h => h.title), ['Archived']);
  assert.equal(historical.status.find(s=>s.outletId==='abc-news').latestHeadline,null);
  assert.equal(historical.status.find(s=>s.outletId==='abc-news').latestPublishedAt,null);
  assert.deepEqual(historical.status.find(s=>s.outletId==='stateline').latestHeadline,{...historical.headlines[0]});
  await offline.close();
  fail = false;
  const resumed = createLocalNews({...options,enabled:true});
  await resumed.collect();
  // The same undated article cannot acquire a new first-seen time.
  const weekLater = await resumed.read('2026-12-08T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
  assert.equal(weekLater.headlines.length, 0);
  await resumed.close();
});

test('existing local archives migrate without losing the original publication or first-seen times', async t => {
  const {DatabaseSync} = await import('node:sqlite');
  const directory = await dataDirectory(t);
  const existing = new DatabaseSync(path.join(directory, 'headlines.sqlite'));
  existing.exec('create table headlines(id text primary key,outletId text,title text,url text,publishedAt text,firstSeenAt text)');
  existing.prepare('insert into headlines values (?,?,?,?,?,?)').run('existing','stateline','Historical story','https://stateline.org/a',from,captured);
  existing.close();
  const local = createLocalNews({directory, enabled:false});
  const {headlines,status} = await local.read(from, to);
  assert.equal(headlines.length, 1);
  assert.equal(headlines[0].author, null);
  assert.equal(headlines[0].publishedAt, from);
  assert.equal(headlines[0].firstSeenAt, captured);
  assert.equal(status.find(s=>s.outletId==='stateline').latestHeadline.id,'existing');
  await local.close();
});

test('local collection limits each feed and reports truncation only beyond the read limit', async t => {
  const directory = await dataDirectory(t);
  let cycle = 0;
  const readOutlet = async () => Array.from({length:101}, (_,i) => ({
    title:'Story '+cycle+'-'+i, url:'https://example.org/'+cycle+'/'+i, publishedAt:null
  }));
  const local = createLocalNews({directory,enabled:true,outlets:[{id:'alpha'}],readOutlet,now:() => new Date(captured)});
  try {
    for (; cycle < 20; cycle++) await local.collect();
    const exact = await local.read(from, to);
    assert.equal(exact.headlines.length, 2000);
    assert.equal(exact.truncated, false);
    assert.equal(exact.status[0].latestPublishedAt,null);
    assert.equal(exact.status[0].latestHeadline,null);
    await local.collect();
    const over = await local.read(from, to);
    assert.equal(over.headlines.length, 2000);
    assert.equal(over.truncated, true);
    const ids = over.headlines.map(row => row.id);
    assert.deepEqual(ids, [...ids].sort());
  } finally { await local.close(); }
});
