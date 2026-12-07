// Replay pages contain one topic. A cursor pins the journal revision while a
// browser follows multiple pages, even if another feed arrives between reads.
const pageSize = 12_000;

function snapshotsFor(polls, topic, start, end) {
  let rank = null;
  let total = null;
  // If the page opens mid-outage, seed it with the last successful list.
  let seed = start;
  while (seed > 0 && !polls[seed].topics) seed--;
  const snapshots = [];
  for (let i = seed; i < end; i++) {
    const { time, topics } = polls[i];
    if (topics) {
      rank = topics.indexOf(topic) + 1 || null;
      total = topics.length;
    }
    if (i >= start) snapshots.push(topics ? {time, rank, total} : {time, rank, total, error:true});
  }
  return snapshots;
}

export class RankHistory {
  constructor(trackGoogleContext = false) {
    this.feeds = new Map();
    this.sequence = 0;
    this.googleText = trackGoogleContext ? new Map() : null;
  }

  record(source, locationId, time, topics, rows) {
    const key = JSON.stringify([source, locationId]);
    let feed = this.feeds.get(key);
    if (!feed) {
      feed = {source, locationId, firstSequence:new Map(), polls:[]};
      this.feeds.set(key, feed);
    }
    const sequence = ++this.sequence;
    for (const topic of topics || []) {
      if (topic && !feed.firstSequence.has(topic)) feed.firstSequence.set(topic, sequence);
    }
    const lastTime = feed.polls.at(-1)?.time;
    const poll = {time, topics, sequence};
    if (this.googleText && source === 'google' && rows) {
      for (const [index,row] of rows.entries()) {
        if (!topics[index] || typeof row.context !== 'string' || !row.context) continue;
        // Multiple places and consecutive polls often carry the same headlines.
        const value = row.context.slice(0, 1200);
        if (!this.googleText.has(value)) this.googleText.set(value, value);
        (poll.googleRelated ??= [])[index] = this.googleText.get(value);
      }
    }
    feed.polls.push(poll);
    if (lastTime && time < lastTime) {
      feed.polls.sort((a,b) => a.time.localeCompare(b.time) || a.sequence - b.sequence);
    }
  }

  // Topic objects are interned by the store; all observations share their
  // identity without retaining duplicate strings, URLs or provider metadata.
  page(topic, allowedGoogleIds, cursor, limit = pageSize) {
    let revision = this.sequence;
    let offset = 0;
    if (cursor !== null) {
      if (!/^\d{1,16}:\d{1,16}$/.test(cursor)) return null;
      [revision, offset] = cursor.split(':').map(Number);
      if (!Number.isSafeInteger(revision) || !Number.isSafeInteger(offset) || revision > this.sequence) return null;
    }
    const feeds = [];
    let skip = offset;
    let count = 0;
    for (const key of Array.from(this.feeds.keys()).sort()) {
      const feed = this.feeds.get(key);
      const first = feed.firstSequence.get(topic);
      if (!first || first > revision || (feed.source === 'google' && !allowedGoogleIds.has(feed.locationId))) continue;
      const polls = revision === this.sequence ? feed.polls : feed.polls.filter(p => p.sequence <= revision);
      if (skip >= polls.length) {
        skip -= polls.length;
        continue;
      }
      const end = Math.min(polls.length, skip + limit - count);
      if (end > skip) {
        const snapshots = snapshotsFor(polls, topic, skip, end);
        feeds.push({source:feed.source, locationId:feed.locationId, snapshots});
        count += snapshots.length;
      }
      if (end < polls.length) return {topicId:topic.id, feeds, nextCursor:revision + ':' + (offset + count)};
      skip = 0;
    }
    return {topicId:topic.id, feeds, nextCursor:null};
  }
}
