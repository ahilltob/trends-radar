// A failed poll leaves the last successful position and its timestamp intact.
// Index the journal once per story so scrubbing only needs a binary search.
export function indexRankHistory(feeds) {
  const byId = new Map();
  for (const { locationId, snapshots } of feeds) {
    if (!byId.has(locationId)) byId.set(locationId, []);
    const history = byId.get(locationId);
    for (const snapshot of snapshots) history.push({ ...snapshot, at: Date.parse(snapshot.time) });
  }
  for (const [locationId, history] of byId) {
    history.sort((a, b) => a.at - b.at);
    let last = { rank: null, total: null, time: null };
    byId.set(locationId, history.map(snapshot => {
      if (!snapshot.error) last = { rank: snapshot.rank, total: snapshot.total, time: snapshot.time };
      return { ...last, at: snapshot.at, failedAt: snapshot.error ? snapshot.time : null };
    }));
  }
  return byId;
}

export function rankAt(history, cursor) {
  if (!history) return null;
  let lo = 0, hi = history.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (history[mid].at <= cursor) lo = mid + 1;
    else hi = mid;
  }
  return lo ? history[lo - 1] : null;
}

export async function loadRankHistory(topicId, readPage) {
  const feeds = [];
  const visited = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({ topic: topicId });
    if (cursor) query.set('cursor', cursor);
    const page = await readPage('/api/replay?' + query);
    if (page?.topicId !== topicId || !Array.isArray(page.feeds)) throw new Error('Invalid replay history.');
    for (const feed of page.feeds) feeds.push(feed);
    cursor = page.nextCursor;
    if (cursor && visited.has(cursor)) throw new Error('Repeated replay history page.');
    visited.add(cursor);
  } while (cursor);
  return indexRankHistory(feeds);
}
