import { appendFile, mkdir, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { RankHistory } from './rank-history.mjs';

// Join the same spelling across feeds, including a multiword CamelCase hashtag.
// Similar headlines and ambiguous abbreviations keep their own identities.
export function topicId(title) {
  const canonical = title.normalize('NFKC').trim()
    .replace(/^#(?=[\p{L}\p{N}_]+$)/u, '')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/[_\s]+/gu, ' ')
    .replace(/[’‘]/gu, "'")
    .toLowerCase();
  return 'live-' + Buffer.from(canonical).toString('base64url');
}

export function titleFold(title) {
  return title.normalize('NFKC').trim()
    .replace(/^#/, '')
    .replace(/[’‘]/gu, "'")
    .replace(/[\s_]+/gu, '')
    .toLowerCase();
}

export function decodeTopicId(id) {
  if (typeof id !== 'string' || !id.startsWith('live-') || id.length <= 5 || id.length > 1024) return null;
  const encoded = id.slice(5);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const canonical = Buffer.from(encoded, 'base64url').toString('utf8');
  return canonical && topicId(canonical) === id ? canonical : null;
}

export function rankedEntry(id, title, rank, row) {
  const entry = {topicId:id, title, rank};
  if (row.searchVolume != null) entry.searchVolume = row.searchVolume;
  if (row.tweetCount != null) entry.tweetCount = row.tweetCount;
  if (row.url) entry.url = row.url;
  return entry;
}

export class RadarStore {
  constructor(directory, { trackRanks = true, trackGoogleContext = true } = {}) {
    this.directory = directory;
    this.rankHistory = trackRanks ? new RankHistory(trackGoogleContext) : null;
    this.firstObservations = new Map();
    this.firstObservationRevision = new Map();
    this.latestByLocation = { google: new Map(), x: new Map() };
    this.topics = new Map();
    this.xSearchTitles = new Map();
    this.savedXPosts = new Map();
    this.health = { google: new Map(), x: new Map() };
    this.xLocations = new Map();
    this.currentXLocations = [];
    this.directoryIncludesCountries = false;
    this.cycles = { google: null, x: null };
    this.writeQueue = Promise.resolve();
    this.skippedRecords = 0;
    this.eventsApplied = 0;
  }

  async load() {
    let files;
    try {
      files = await readdir(this.directory);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const file of files.filter(file => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)).sort()) {
      const lines = createInterface({
        input: createReadStream(path.join(this.directory, file), { encoding: 'utf8' }),
        crlfDelay: Infinity
      });
      for await (const line of lines) {
        if (!line.trim()) continue;
        try {
          this.apply(JSON.parse(line));
        } catch {
          this.skippedRecords++;
        }
      }
    }
    if (this.skippedRecords) console.warn('Skipped unreadable radar journal records:', this.skippedRecords);
  }

  async record(event) {
    const write = this.writeQueue.then(async () => {
      await mkdir(this.directory, { recursive: true });
      const file = path.join(this.directory, event.time.slice(0, 10) + '.jsonl');
      // A leading newline also separates a new snapshot from an interrupted write.
      await appendFile(file, '\n' + JSON.stringify(event) + '\n', 'utf8');
      this.apply(event);
    });
    this.writeQueue = write.catch(() => {});
    return write;
  }

  apply(event, seq = null) {
    const { source, time, locationId } = event;
    this.eventsApplied++;
    const revision = seq ?? this.eventsApplied;
    if (event.type === 'x-posts') {
      if (typeof event.cacheKey === 'string' && Array.isArray(event.posts)) {
        this.savedXPosts.set(event.cacheKey, {posts:event.posts, fetchedAt:time});
      }
      return;
    }
    if (event.type === 'directory') {
      this.directoryCheckedAt = time;
      this.directoryComplete = event.complete !== false;
      this.directoryMethod = event.method || null;
      this.currentXLocations = event.locations;
      // Older journals resolved only cities even when the upstream list included countries.
      this.directoryIncludesCountries = event.includesCountries === true || event.locations.some(item => item.kind === 'country');
      for (const location of event.locations) this.xLocations.set(location.id, location);
      return;
    }
    if (event.type === 'cycle') {
      const lastCompletedAt = this.cycles[source]?.completedAt;
      this.cycles[source] = { ...event, completedAt: event.completedAt || lastCompletedAt };
      return;
    }
    if (event.type !== 'feed') return;
    const health = this.health[source];
    const previous = health.get(locationId);
    const latestAttempt = !previous || time >= previous.lastAttemptAt;
    const lastSuccessAt = !event.error && (!previous?.lastSuccessAt || time > previous.lastSuccessAt)
      ? time : previous?.lastSuccessAt ?? null;
    if (latestAttempt) {
      health.set(locationId, {
        locationId, source, lastAttemptAt: time, lastSuccessAt,
        state: event.error ? 'error' : 'ok',
        count: event.error ? null : event.rows.length,
        error: event.error || null
      });
    } else if (lastSuccessAt !== previous.lastSuccessAt) {
      health.set(locationId, { ...previous, lastSuccessAt });
    }
    if (event.error) {
      this.rankHistory?.record(source, locationId, time, null);
      return;
    }

    const rows = [];
    const rankedTopics = this.rankHistory && new Array(event.rows.length);
    for (const [index, row] of event.rows.entries()) {
      const title = row.title?.trim();
      if (!title) continue;
      const id = topicId(title);
      const entry = rankedEntry(id, title, index + 1, row);
      rows.push(entry);
      if (!this.topics.has(id)) this.topics.set(id, { id, title });
      if (rankedTopics) rankedTopics[index] = this.topics.get(id);
      if (source === 'x') this.xSearchTitles.set(id, title);
      const key = JSON.stringify([source, locationId, id]);
      const first = this.firstObservations.get(key);
      if (!first || time < first.time) {
        this.firstObservations.set(key, { ...entry, source, locationId, time });
        this.firstObservationRevision.set(key, revision);
      }
    }

    this.rankHistory?.record(source, locationId, time, rankedTopics, event.rows);
    const latest = this.latestByLocation[source];
    if (!latest.has(locationId) || time >= latest.get(locationId).time) {
      latest.set(locationId, { source, locationId, time, rows });
    }
  }

  report(googleIds, { since } = {}) {
    // The journal remains the record of every poll. Limit the current product view
    // to feeds in its configured catalog, including history loaded from older runs.
    const inScope = row => !googleIds || row.source !== 'google' || googleIds.has(row.locationId);
    const observations = since == null
      ? Array.from(this.firstObservations.values()).filter(inScope)
      : Array.from(this.firstObservations.entries())
          .filter(([key, row]) => inScope(row) && (this.firstObservationRevision.get(key) ?? 0) > since)
          .map(([, row]) => row);
    observations.sort((a, b) => a.time.localeCompare(b.time));
    const topicIds = new Set(observations.map(row => row.topicId));
    return {
      topics: Array.from(this.topics.values()).filter(topic => topicIds.has(topic.id)),
      observations,
      availability: [...this.health.google.values(), ...this.health.x.values()].filter(inScope),
      latestFeeds: [...this.latestByLocation.google.values(), ...this.latestByLocation.x.values()].filter(inScope)
    };
  }
}
