import { createHash } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { NEWS_OUTLETS, fetchHeadlines } from './news.mjs';

const intervalMs = 15 * 60_000;
const maxHeadlines = 2000;
const abcLifetimeMs = 7 * 24 * 60 * 60_000;

function headlineId(outletId, url) {
  return createHash('sha256').update(outletId + '\n' + url).digest('hex');
}

function pruneExpiredAbc(db, date) {
  const cutoff = new Date(date.getTime() - abcLifetimeMs).toISOString();
  db.prepare("delete from headlines where outletId = 'abc-news' and (firstSeenAt <= ? or publishedAt <= ?)").run(cutoff, cutoff);
  return cutoff;
}

export function createLocalNews({directory, enabled, outlets = NEWS_OUTLETS,
  readOutlet = fetchHeadlines, now = () => new Date()}) {
  const filename = path.join(directory, 'headlines.sqlite');
  let opening, pending, timer, closed = false;

  // A fresh offline session does not create a database. The local reader also
  // works after collection has been switched off and the server restarted.
  async function database(write) {
    if (!opening && !write) {
      try { await access(filename); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }
    if (closed && !write) throw new Error('The headline store is closed.');
    opening ??= (async () => {
      if (write) await mkdir(directory, {recursive:true});
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(filename);
      try {
        db.exec(`
          pragma busy_timeout = 5000;
          pragma secure_delete = on;
          begin immediate;
          create table if not exists headlines (
            id text primary key, outletId text not null, title text not null,
            url text not null, publishedAt text, firstSeenAt text not null, author text, summary text
          );
          create index if not exists headlines_time
            on headlines(coalesce(publishedAt,firstSeenAt) desc, id);
          create index if not exists headlines_outlet on headlines(outletId);
          create index if not exists headlines_outlet_publication
            on headlines(outletId,publishedAt desc,id) where publishedAt is not null;
          create table if not exists expired_abc_ids (id text primary key);
          create trigger if not exists remember_expired_abc after delete on headlines
            when old.outletId = 'abc-news' begin
              insert or ignore into expired_abc_ids (id) values (old.id);
            end;
          create table if not exists outlet_status (
            outletId text primary key, lastAttemptAt text not null,
            lastSuccessAt text, error text
          );
        `);
        const columns = db.prepare('pragma table_info(headlines)').all().map(column => column.name);
        if (!columns.includes('author')) db.exec('alter table headlines add column author text');
        if (!columns.includes('summary')) db.exec('alter table headlines add column summary text');
        db.exec('commit');
        return db;
      } catch (error) { db.close(); throw error; }
    })().catch(error => { opening = null; throw error; });
    return opening;
  }

  async function saveOutlet(outlet, db) {
    let items = [], error = null;
    async function lookupPublications(outletId, urls) {
      const ids = urls.map(url => headlineId(outletId, url));
      const rows = db.prepare(`
        select url,publishedAt from headlines
        where id in (select value from json_each(?)) and publishedAt is not null
      `).all(JSON.stringify(ids));
      return Object.fromEntries(rows.map(row => [row.url, row.publishedAt]));
    }
    try { items = (await readOutlet(outlet, fetch, lookupPublications)).slice(0, 100); }
    catch (cause) { error = String(cause?.message || 'The outlet feed could not be read.').slice(0, 300); }
    const captured = now();
    const at = captured.toISOString();
    db.exec('begin immediate');
    try {
      const cutoff = outlet.id === 'abc-news' ? pruneExpiredAbc(db, captured) : null;
      const expired = db.prepare('select 1 from expired_abc_ids where id=?');
      const insert = db.prepare(`
        insert into headlines (id,outletId,title,url,publishedAt,firstSeenAt,author,summary) values (?,?,?,?,?,?,?,?)
        on conflict(id) do update set author=coalesce(headlines.author,excluded.author),
          summary=coalesce(headlines.summary,excluded.summary),
          title=case when excluded.firstSeenAt < headlines.firstSeenAt then excluded.title else headlines.title end,
          publishedAt=case
            when excluded.outletId='ctv-news' then coalesce(headlines.publishedAt,excluded.publishedAt)
            when excluded.firstSeenAt < headlines.firstSeenAt then excluded.publishedAt
            else headlines.publishedAt end,
          firstSeenAt=min(headlines.firstSeenAt,excluded.firstSeenAt)
          where excluded.firstSeenAt < headlines.firstSeenAt or (headlines.author is null and excluded.author is not null)
            or (headlines.summary is null and excluded.summary is not null)
            or (excluded.outletId='ctv-news' and headlines.publishedAt is null and excluded.publishedAt is not null)
      `);
      for (const {title, url, publishedAt, author, summary} of items) {
        const id = headlineId(outlet.id, url);
        if (cutoff && publishedAt && publishedAt <= cutoff) {
          // A later feed can supply a date for a previously undated story.
          db.prepare('delete from headlines where id=?').run(id);
          db.prepare('insert or ignore into expired_abc_ids values (?)').run(id);
          continue;
        }
        if (cutoff && expired.get(id)) continue;
        insert.run(id, outlet.id, title, url, publishedAt ?? null, at, author ?? null, summary || null);
      }
      db.prepare(`
        insert into outlet_status (outletId,lastAttemptAt,lastSuccessAt,error) values (?,?,?,?)
        on conflict(outletId) do update set
          lastAttemptAt=max(lastAttemptAt,excluded.lastAttemptAt),
          lastSuccessAt=case when lastSuccessAt is null or excluded.lastSuccessAt > lastSuccessAt
            then excluded.lastSuccessAt else lastSuccessAt end,
          error=case when excluded.lastAttemptAt >= lastAttemptAt then excluded.error else error end
      `).run(outlet.id, at, error === null ? at : null, error);
      db.exec('commit');
    } catch (cause) { db.exec('rollback'); throw cause; }
  }

  function collect() {
    if (!enabled || closed) return Promise.resolve();
    if (!pending) {
      pending = (async () => {
        const db = await database(true);
        const results = await Promise.allSettled(outlets.map(outlet => saveOutlet(outlet, db)));
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
      })().finally(() => { pending = null; });
    }
    return pending;
  }

  async function read(from, to) {
    const db = await database(false);
    if (!db) return {headlines:[], status:[], truncated:false};
    const asOf = now();
    pruneExpiredAbc(db, asOf);
    const rows = db.prepare(`
      select id,outletId,title,url,publishedAt,firstSeenAt,author,summary from headlines
      where coalesce(publishedAt,firstSeenAt) >= ? and coalesce(publishedAt,firstSeenAt) < ?
      order by coalesce(publishedAt,firstSeenAt) desc, id asc limit ?
    `).all(from, to, maxHeadlines + 1);
    const status = db.prepare(`
      select a.value as outletId,s.lastAttemptAt,s.lastSuccessAt,s.error,h.publishedAt as latestPublishedAt,
        case when h.id is not null then json_object(
          'id',h.id,'outletId',h.outletId,'title',h.title,'url',h.url,'author',h.author,
          'publishedAt',h.publishedAt,'firstSeenAt',h.firstSeenAt,'summary',h.summary) end as latestHeadline
      from json_each(?) a left join outlet_status s on s.outletId=a.value
      left join headlines h on h.id=(
        select item.id from headlines item where item.outletId=a.value and item.publishedAt<=?
        order by item.publishedAt desc,item.id limit 1
      ) order by a.value
    `).all(JSON.stringify(outlets.map(outlet => outlet.id)), asOf.toISOString())
      .map(row => ({...row, latestHeadline:JSON.parse(row.latestHeadline)}));
    return {headlines:rows.slice(0, maxHeadlines), status, truncated:rows.length > maxHeadlines};
  }

  function start() {
    if (timer || !enabled || closed) return;
    const poll = () => collect().catch(error => console.error('Local headline collection failed:', error.message));
    timer = setInterval(poll, intervalMs);
    timer.unref();
    poll();
  }

  async function close() {
    clearInterval(timer);
    if (closed) return;
    closed = true;
    try { await pending; } finally { (await opening)?.close(); }
  }

  return {read, start, close, collect};
}
