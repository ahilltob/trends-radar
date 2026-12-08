export const stepMs = 15 * 60_000;

export function headlineReplayRange(feedStart, feedEnd, publication) {
  const at = Date.parse(publication);
  return Number.isFinite(at)
    ? {start:Math.min(feedStart,at), end:Math.max(feedEnd,at)}
    : {start:feedStart, end:feedEnd};
}

// Keep a short lead-in on the axis, and open on the first frame with a sighting.
// An explicitly selected headline has its own timestamp, even outside the feeds.
export function topicReplayWindow(feedStart, feedEnd, firstSighting, publication) {
  const hasSighting = Number.isFinite(firstSighting);
  const topicStart = hasSighting ? Math.max(feedStart, firstSighting - stepMs) : feedStart;
  const {start, end} = headlineReplayRange(topicStart, feedEnd, publication);
  const publishedAt = Date.parse(publication);
  const cursor = Number.isFinite(publishedAt) ? publishedAt : hasSighting ? firstSighting : end;
  return {start, end, cursor};
}

// A feed contributes once in each interval where a successful poll listed
// the topic. Do not project its previous rank through an outage or omission.
export function timelineBars(rows, start, end, history, visibleIds) {
  const span = Math.max(1, end - start);
  const width = stepMs * Math.max(1, Math.ceil(span / (46 * stepMs)));
  const bins = new Map();
  function listed(id, at) {
    if (!id || !Number.isFinite(at) || at < start || at > end) return;
    const i = Math.floor((at - start) / width);
    if (!bins.has(i)) bins.set(i, { at, lastAt: at, until: Math.min(start + (i+1)*width, end), feeds: new Set() });
    const bar = bins.get(i);
    bar.at = Math.min(bar.at, at);
    bar.lastAt = Math.max(bar.lastAt, at);
    bar.feeds.add(id);
  }
  // The first-sighting records are available even while the journal loads.
  for (const row of rows) {
    if (!visibleIds || visibleIds.has(row.locationId)) listed(row.locationId, row.at ?? Date.parse(row.time));
  }
  if (history) {
    for (const id of visibleIds ?? history.keys()) {
      for (const poll of history.get(id) || []) {
        if (poll.rank != null && !poll.failedAt) listed(id, poll.at);
      }
    }
  }
  return Array.from(bins.values(), ({at,lastAt,until,feeds}) => ({at,lastAt,until,count:feeds.size}))
    .sort((a,b) => a.at-b.at);
}

// All sources share a clock. Visit real rank changes between quarter-hours,
// including polls that arrived a few seconds after their scheduled time.
export function replayStops(history, rows) {
  const times = new Set(rows.map(row => row.at ?? Date.parse(row.time)));
  for (const snapshots of history?.values() || []) {
    let previous;
    for (const snapshot of snapshots) {
      if (previous?.rank !== snapshot.rank || Boolean(previous?.failedAt) !== Boolean(snapshot.failedAt) ||
          (snapshot.rank != null && previous?.total !== snapshot.total)) times.add(snapshot.at);
      previous = snapshot;
    }
  }
  return Array.from(times).sort((a, b) => a - b);
}

function upperBound(stops, time) {
  let low = 0, high = stops.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (stops[mid] <= time) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function nextReplayTime(stops, start, end, now) {
  const nextTick = start + (Math.floor((now - start) / stepMs) + 1) * stepMs;
  return Math.min(end, nextTick, stops[upperBound(stops, now)] ?? end);
}

// A single paint can cover many millisecond-spaced polls. Only use events
// already reached by the clock, and always include the exact last instant.
export function latestReplayTime(stops, start, end, through) {
  if (through >= end) return end;
  const tick = start + Math.floor((through - start) / stepMs) * stepMs;
  return Math.max(start, tick, stops[upperBound(stops, through) - 1] ?? start);
}
