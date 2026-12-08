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

function waitForRankRetry(signal) {
  signal?.throwIfAborted();
  return new Promise((resolve,reject) => {
    const retry = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, 750);
    function cancel() {
      clearTimeout(retry);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', cancel, {once:true});
  });
}

export async function loadRankHistory(topicId, readPage, signal) {
  const feeds = [];
  const visited = new Set();
  let cursor;
  let retried = false;
  for (;;) {
    signal?.throwIfAborted();
    const query = new URLSearchParams({ topic: topicId });
    if (cursor) query.set('cursor', cursor);
    let page;
    try {
      page = await readPage('/api/replay?' + query);
    } catch (error) {
      const status = error?.status;
      const oldCursor = cursor && status===400 && error.message==='Invalid replay cursor.';
      const temporary = error instanceof TypeError || error?.name==='TimeoutError' ||
        status===408 || status===429 || (status>=500 && status<600);
      if (retried || signal?.aborted || (!temporary && !oldCursor)) throw error;
      retried = true;
      await waitForRankRetry(signal);
      // Another server may reject the revision in the cursor. Start a fresh
      // read so pages from the two revisions are never combined.
      if (oldCursor) {
        feeds.length = 0;
        visited.clear();
        cursor = undefined;
      }
      continue;
    }
    if (page?.topicId !== topicId || !Array.isArray(page.feeds)) throw new Error('Invalid replay history.');
    for (const feed of page.feeds) feeds.push(feed);
    cursor = page.nextCursor;
    if (!cursor) return indexRankHistory(feeds);
    if (visited.has(cursor)) throw new Error('Repeated replay history page.');
    visited.add(cursor);
  }
}
