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
