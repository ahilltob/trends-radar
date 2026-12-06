export const stepMs = 15 * 60_000;

export function headlineReplayRange(feedStart, feedEnd, publication) {
  const at = Date.parse(publication);
  return Number.isFinite(at)
    ? {start:Math.min(feedStart,at), end:Math.max(feedEnd,at)}
    : {start:feedStart, end:feedEnd};
}

// Group crowded sightings for the chart, but anchor each bar at its first
// real timestamp. A sighting at the very end has its own right-edge marker.
export function timelineBars(rows, start, end) {
  const span = Math.max(1, end - start);
  const width = stepMs * Math.max(1, Math.ceil(span / (46 * stepMs)));
  const bins = new Map();
  for (const row of rows) {
    const at = row.at ?? Date.parse(row.time);
    if (at < start || at > end) continue;
    const i = at === end ? Math.ceil((end - start) / width) : Math.floor((at - start) / width);
    if (!bins.has(i)) bins.set(i, { at, until: Math.min(start + (i+1)*width, end), count: 0 });
    const bar = bins.get(i);
    bar.at = Math.min(bar.at, at);
    bar.count++;
  }
  return Array.from(bins.values()).sort((a,b) => a.at-b.at);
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
