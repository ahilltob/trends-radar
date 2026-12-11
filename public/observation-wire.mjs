// Topic ids, feeds and timestamps repeat throughout the list of first sightings.
// Latest feed rows still carry the complete titles, links, volumes and ranks.
export function packFirstSightings(observations, topics) {
  const topicIndex = new Map(topics.map((topic, index) => [topic.id, index]));
  const feedIndex = new Map();
  const timeIndex = new Map();
  const feeds = [];
  const times = [];
  const spellings = [];
  const spellingIndex = new Map();
  const entries = observations.map(({topicId, source, locationId, time, title}) => {
    const key = source + '/' + locationId;
    if (!feedIndex.has(key)) {
      feedIndex.set(key, feeds.length);
      feeds.push([source, locationId]);
    }
    if (!timeIndex.has(time)) {
      timeIndex.set(time, times.length);
      times.push(time);
    }
    const topic = topicIndex.get(topicId);
    const entry = [topic, feedIndex.get(key), timeIndex.get(time)];
    // A shared topic can be displayed as an X hashtag while Google actually
    // recorded the plain words. Transmit differing spellings just once.
    if (title && title !== topics[topic]?.title) {
      if (!spellingIndex.has(title)) {
        spellingIndex.set(title, spellings.length);
        spellings.push(title);
      }
      entry.push(spellingIndex.get(title));
    }
    return entry;
  });
  return { feeds, times, entries, ...(spellings.length && {spellings}) };
}

export function unpackLiveReport(report) {
  if (!report.firstSightings) return report;
  const { firstSightings, ...rest } = report;
  const { feeds, times, entries, spellings } = firstSightings;
  const observations = entries.map(([topic, feed, time, spelling]) => ({
    topicId: rest.topics[topic].id,
    source: feeds[feed][0],
    locationId: feeds[feed][1],
    time: times[time],
    ...(spelling != null && {title:spellings[spelling]})
  }));
  return { ...rest, observations };
}

export function mergeLiveDelta(previous, rawDelta) {
  if (!rawDelta?.delta) return unpackLiveReport(rawDelta);
  if (!previous || previous.currentOnly || rawDelta.baseRevision !== previous.revision) return null;
  const { delta: _delta, baseRevision: _base, currentOnly: _current, ...rest } = unpackLiveReport(rawDelta);
  const incoming = rest.observations || [];
  let topics = previous.topics || [];
  let observations = previous.observations || [];
  if (incoming.length) {
    const topicMap = new Map(topics.map(topic => [topic.id, topic]));
    let topicsChanged = false;
    for (const topic of rest.topics || []) {
      if (!topicMap.has(topic.id)) {
        topicMap.set(topic.id, topic);
        topicsChanged = true;
      }
    }
    if (topicsChanged) topics = Array.from(topicMap.values());
    const obsMap = new Map();
    for (const row of observations) {
      obsMap.set(row.source + '\0' + row.locationId + '\0' + row.topicId, row);
    }
    let obsChanged = false;
    for (const row of incoming) {
      const key = row.source + '\0' + row.locationId + '\0' + row.topicId;
      const existing = obsMap.get(key);
      if (!existing || row.time < existing.time) {
        obsMap.set(key, row);
        obsChanged = true;
      }
    }
    if (obsChanged) observations = Array.from(obsMap.values()).sort((a, b) => a.time.localeCompare(b.time));
  }
  return { ...previous, ...rest, topics, observations };
}
