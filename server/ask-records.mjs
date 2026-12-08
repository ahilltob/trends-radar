import { buildPlaceIndex } from '../public/places.mjs';
import { GOOGLE_LOCATIONS } from './google.mjs';
import { X_LOCATIONS } from './x.mjs';
import { NEWS_OUTLETS } from './news.mjs';
import { topicId } from './store.mjs';

const day = 86_400_000;
const outputLimit = 24;
const outletById = new Map(NEWS_OUTLETS.map(outlet => [outlet.id, outlet]));
const words = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return NaN;
  return Date.parse(value);
}

function bounds(args, context) {
  const cutoff = instant(context.asOf);
  const end = args.to ? Math.min(instant(args.to), cutoff) : cutoff;
  const start = args.from ? instant(args.from) : null;
  if (!Number.isFinite(end) || (start !== null && (!Number.isFinite(start) || start > end))) {
    throw new Error('Use a time range ending at or before the map time, with a timezone on both timestamps.');
  }
  return {start, end, historical:context.mode === 'replay' || end < cutoff};
}

function catalog(store, googleLocations) {
  const x = new Map(X_LOCATIONS.map(place => [place.id, place]));
  // An unlisted city only joins the map once its dedicated X feed is verified.
  const halifax = store.xLocations.get('x-halifax');
  if (halifax) x.set(halifax.id, {...halifax, directoryStatus:'verified'});
  return buildPlaceIndex([
    ...googleLocations.map(place => ({...place, source:'google'})),
    ...Array.from(x.values(), place => ({...place, source:'x'}))
  ]);
}

function findPlace(index, value) {
  if (!value) return null;
  const term = words(value);
  if (['usa','u s','u s a','united states of america'].includes(term)) return index.byId.get('US');
  return index.byId.get(value) || index.placeForFeed(value) ||
    index.places.find(place => words(place.id) === term || words(place.name) === term) || null;
}

function inScope(place, selected, nearby) {
  if (!selected || place.id === selected.id) return true;
  return nearby && (place.country === selected.id || place.parentIds.includes(selected.id));
}

function result(kind, asOf, rows, sourceFor, extra = {}) {
  const shown = rows.slice(0, outputLimit);
  return {kind, asOf:new Date(asOf).toISOString(), total:rows.length, truncated:shown.length < rows.length,
    rows:shown, sources:shown.map(sourceFor), ...extra};
}

function trendSource(row) {
  const time = row.firstSeenAt || row.time;
  return {title:row.title + ' · ' + (row.source === 'x' ? 'X' : 'Google') + ' · ' + row.place,
    topicId:row.topicId, placeId:row.placeId, time, source:row.source};
}

// The journal sorts polls by observation time, including delayed writes.
function upperBound(polls, end) {
  let lo = 0, hi = polls.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (Date.parse(polls[mid].time) <= end) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function placeRows(rows, info, latest, baseline, topic, order) {
  const oldRanks = new Map();
  if (order === 'rising') {
    if (baseline === latest) return;
    baseline.topics.forEach((item, i) => {
      if (item && !oldRanks.has(item.id)) oldRanks.set(item.id, i + 1);
    });
  }
  const seen = new Set();
  latest.topics.forEach((item, index) => {
    if (!item || seen.has(item.id) || (topic && item.id !== topic)) return;
    seen.add(item.id);
    const rank = index + 1;
    const row = {...info, title:item.title, topicId:item.id, time:latest.time, rank};
    if (order === 'rising') {
      const previousRank = oldRanks.get(item.id);
      if (!previousRank || previousRank <= rank) return;
      Object.assign(row, {previousRank, previousTime:baseline.time, rankGain:previousRank - rank});
    }
    rows.push(row);
  });
}

function lookupTrends(store, index, args, selected, range) {
  const {kind, topic, order} = args;
  const {start, end} = range;
  const rows = [];
  const topicKey = topic && (store.topics.has(topic) ? topic : topicId(topic));
  const topicObject = store.topics.get(topicKey);
  const coverage = {feedsWithSnapshots:0, feedsWithFailedLatestAttempt:0};
  const windowStart = start ?? (order === 'rising' ? end - day : null);
  const scope = new Set();
  for (const feed of store.rankHistory.feeds.values()) {
    const place = index.placeForFeed(feed.locationId);
    if (!place || (args.source && args.source !== 'both' && args.source !== feed.source) ||
        !inScope(place, selected, args.includeNearby)) continue;
    // Without a place, a general ranking starts with the two countries. Topic
    // history, or an explicit request for nearby feeds, includes local feeds.
    if (!selected && kind === 'place_trends' && !args.includeNearby && place.kind !== 'country') continue;
    const count = upperBound(feed.polls, end);
    if (!count) continue;
    const begin = windowStart === null ? 0 : upperBound(feed.polls, windowStart - 1);
    if (begin >= count) continue;
    const failed = !feed.polls[count-1].topics;
    if (failed) coverage.feedsWithFailedLatestAttempt++;
    let last = count - 1;
    while (last >= begin && !feed.polls[last].topics) last--;
    if (last < begin) continue;
    const latest = feed.polls[last];
    coverage.feedsWithSnapshots++;
    scope.add(feed.locationId);
    const info = {source:feed.source, place:place.name, placeId:place.id, locationId:feed.locationId};
    if (failed) info.latestAttemptFailed = true;
    if (kind === 'place_trends') {
      let baseline = latest;
      if (order === 'rising') {
        let oldest = begin;
        while (!feed.polls[oldest].topics) oldest++;
        baseline = feed.polls[oldest];
      }
      placeRows(rows, info, latest, baseline, topicKey, order);
      continue;
    }
    const first = store.firstObservations.get(JSON.stringify([feed.source, feed.locationId, topicKey]));
    if (!first || Date.parse(first.time) > end) continue;
    let lastMention, relatedText, runStartedAt;
    for (let i = last; i >= begin; i--) {
      const poll = feed.polls[i];
      const position = poll.topics?.indexOf(topicObject) ?? -1;
      if (position >= 0) {
        lastMention = poll;
        relatedText = poll.googleRelated?.[position];
        let oldest = i;
        while (oldest > begin && feed.polls[oldest - 1].topics?.includes(topicObject)) oldest--;
        runStartedAt = feed.polls[oldest].time;
        break;
      }
    }
    if (!lastMention) continue;
    rows.push({...info, title:first.title, topicId:topicKey, firstSeenAt:first.time, firstRank:first.rank,
      runStartedAt, lastSeenAt:lastMention.time, rank:latest.topics.indexOf(topicObject) + 1 || null, rankAt:latest.time,
      ...(relatedText ? {googleRelatedText:relatedText, googleRelatedAt:lastMention.time} : {})});
  }
  if (kind === 'topic_history') rows.sort((a,b) => a.firstSeenAt.localeCompare(b.firstSeenAt));
  else rows.sort((a,b) => (b.rankGain || 0) - (a.rankGain || 0) || a.rank - b.rank || a.place.localeCompare(b.place));
  const note = kind === 'topic_history'
    ? 'First seen is the first saved appearance in that individual feed. A null rank means the latest successful snapshot did not list the topic.'
    : order === 'rising'
      ? 'Each gain compares the earliest and latest successful snapshots in the window for that same feed. Only topics ranked in both are included.'
      : 'Each rank comes from the latest successful snapshot in the requested window for that individual feed.';
  const meta = {coverage, note};
  if (selected) meta.place = {name:selected.name, kind:selected.kind, sources:Object.keys(selected.feeds)};
  // Suggest only names actually seen in the requested scope and time window.
  if (!rows.length && topic && !topic.startsWith('live-')) {
    const needle = ' ' + words(topic) + ' ';
    const alternatives = new Set();
    for (const row of store.firstObservations.values()) {
      const time = Date.parse(row.time);
      if (scope.has(row.locationId) && time <= end && (start === null || time >= start) &&
          row.topicId !== topicKey && (' ' + words(row.title) + ' ').includes(needle)) alternatives.add(row.title);
      if (alternatives.size >= 8) break;
    }
    if (alternatives.size) meta.suggestedTopics = [...alternatives];
  }
  return result(kind, end, rows, trendSource, meta);
}

function safeArticleUrl(value, outlet) {
  try {
    const link = new URL(value);
    if (link.protocol !== 'https:' || link.username || link.password ||
        !outlet.hosts.some(host => link.hostname === host || link.hostname.endsWith('.' + host))) return null;
    return link.href;
  } catch { return null; }
}

async function readAskNews(store, readNews, from, to) {
  if (store.externalScheduler) {
    try {
      const response = await store.request('rpc/read_trends_radar_ask_news', {method:'POST',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({p_from:from,p_to:to})});
      return await response.json();
    } catch (error) {
      // Existing installations may not yet have the timestamped news reader.
      if (error.status !== 404) throw error;
    }
  }
  return readNews(from, to);
}

async function lookupHeadlines(store, readNews, args, selected, range) {
  const {end, historical} = range;
  // The news reader accepts windows of up to seven days and uses an exclusive end.
  const start = Math.max(range.start ?? end - day + 1, end - 7 * day + 1);
  const news = await readAskNews(store, readNews, new Date(start).toISOString(), new Date(end + 1).toISOString());
  // A topic ID encodes its own search words. Reading a future title from the
  // full catalog here would let later records influence a replay lookup.
  const topic = args.topic?.startsWith('live-') ? Buffer.from(args.topic.slice(5), 'base64url').toString('utf8') : args.topic;
  const phrase = words(topic);
  const rows = [];
  for (const article of news.headlines) {
    const outlet = outletById.get(article.outletId);
    const firstSeen = instant(article.firstSeenAt);
    const knows = (stamp, legacy) => stamp ? instant(stamp) <= end : legacy;
    const publishedAt = knows(article.publicationKnownAt, !historical || article.outletId !== 'ctv-news')
      ? article.publishedAt || null : null;
    const published = publishedAt ? instant(publishedAt) : null;
    if (!outlet || !knows(article.titleKnownAt,true) || !Number.isFinite(firstSeen) || firstSeen > end ||
        (published !== null && (!Number.isFinite(published) || published > end)) || (published ?? firstSeen) < start) continue;
    const summary = knows(article.summaryKnownAt,!historical) ? article.summary : null;
    const text = ' ' + words(article.title + ' ' + (summary || '')) + ' ';
    let matchBasis = 'Saved headline';
    if (phrase) {
      const match = article.matchReviews?.some(review => review.verdict === 'match' &&
        knows(review.verdictKnownAt,!historical) &&
        instant(review.seenAt) <= end && topicId(review.topicTitle) === topicId(topic) &&
        (!args.source || args.source === 'both' || review.source === args.source));
      if (match) matchBasis = 'Saved topic match';
      else if (text.includes(' ' + phrase + ' ')) matchBasis = 'Mentions the search words';
      else continue;
    } else if (selected) {
      if (selected.kind === 'country' && outlet.country !== selected.country) continue;
      if (selected.kind !== 'country' && !text.includes(' ' + words(selected.name) + ' ')) continue;
    }
    rows.push({title:article.title, url:safeArticleUrl(article.url, outlet), outlet:outlet.name, publishedAt,
      firstSeenAt:article.firstSeenAt, ...(summary ? {summary} : {}), matchBasis});
  }
  rows.sort((a,b) => Number(b.matchBasis === 'Saved topic match') - Number(a.matchBasis === 'Saved topic match') ||
    Date.parse(b.publishedAt || b.firstSeenAt) - Date.parse(a.publishedAt || a.firstSeenAt));
  const data = result('headlines', end, rows, row => ({title:row.outlet + ' · ' + row.title, url:row.url,
    time:row.publishedAt || row.firstSeenAt}), {from:new Date(start).toISOString(),
    note:'Topic-related articles can come from any newsroom. A mention or a matched article is a lead, and does not establish why people searched.'});
  data.truncated ||= Boolean(news.truncated);
  return data;
}

// The caller supplies the trusted map time independently from model arguments.
export function createAskRecords({store, readNews, googleLocations = GOOGLE_LOCATIONS}) {
  return async function lookup(args, context) {
    const range = bounds(args, context);
    if (!['place_trends','topic_history','headlines'].includes(args.kind)) throw new Error('Unknown saved-record lookup.');
    if (args.source && !['google','x','both'].includes(args.source)) throw new Error('Choose Google, X or both.');
    if (args.kind === 'topic_history' && !args.topic) throw new Error('Choose a topic to read its history.');
    // A topic-only headline lookup reads the news archive directly. Its time
    // and subject are already specified, so it needs no ranking or map catalog.
    if (args.kind === 'headlines' && args.topic && !args.place) return lookupHeadlines(store,readNews,args,null,range);
    if (store.externalScheduler) await store.refresh();
    const index = catalog(store, googleLocations);
    const selected = findPlace(index, args.place);
    if (args.place && !selected) return result(args.kind, range.end, [], trendSource, {note:'This place is outside the supported feed catalog. Try a Canadian or U.S. place name or map place ID.'});
    if (args.kind === 'headlines') return lookupHeadlines(store, readNews, args, selected, range);
    if (!store.rankHistory) throw new Error('Saved rank history is unavailable.');
    return lookupTrends(store, index, args, selected, range);
  };
}
