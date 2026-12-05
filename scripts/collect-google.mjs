import path from 'node:path';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { GOOGLE_LOCATIONS } from '../server/google.mjs';
import { createRadarServer } from '../server/main.mjs';
import { RadarStore } from '../server/store.mjs';

// Probe both countries and representative subnational feeds without publishing topics.
// Passing a directory records the full catalog using the local app's journal format.
const directory = process.argv[2];
const probeIds = new Set(['CA','US','CA-ON','US-MI','505']);
const target = directory ? path.resolve(directory) : await mkdtemp(path.join(tmpdir(), 'radar-probe-'));
let app;
try {
  const store = new RadarStore(target);
  app = await createRadarServer({
    env: { GOOGLE_LIVE_ENABLED: 'true' },
    store,
    googleLocations: directory ? GOOGLE_LOCATIONS : GOOGLE_LOCATIONS.filter(place => probeIds.has(place.id))
  });
  const result = await app.collectGoogleOnce();
  if (result.due) {
    const locations = [...store.latestByLocation.google.values()].filter(feed => feed.time >= result.lastStartedAt);
    const rows = locations.reduce((count, feed) => count + feed.rows.length, 0);
    console.log(JSON.stringify({ mode:directory ? 'archive' : 'probe', observedAt:result.lastCompletedAt,
      successfulFeeds:result.successfulLocations, failedFeeds:result.failedLocations,
      skippedFeeds:result.skippedLocations, topicRows:rows,
      ...(directory ? {} : {feeds:[...store.health.google.values()].map(feed=>({
        geo:feed.locationId, state:feed.state, topicRows:feed.count, error:feed.error
      }))}) }));
  } else {
    console.log('This interval was already recorded, or a provider retry deadline is still in effect.');
  }
  if (process.env.GITHUB_OUTPUT) {
    // Only booleans are written to Actions outputs. Upstream text stays in the journal.
    await appendFile(process.env.GITHUB_OUTPUT, 'no_success=' + Boolean(result.due && !result.successfulLocations) + '\n');
  } else if (result.due && !result.successfulLocations) {
    process.exitCode = 1;
  }
} finally {
  await app?.close();
  if (!directory) await rm(target, { recursive:true, force:true });
}
