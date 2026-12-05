// Topic ids, feeds and timestamps repeat throughout the list of first sightings.
// Latest feed rows still carry the complete titles, links, volumes and ranks.
export function packFirstSightings(observations, topics) {
  const topicIndex = new Map(topics.map((topic, index) => [topic.id, index]));
  const feedIndex = new Map();
  const timeIndex = new Map();
  const feeds = [];
  const times = [];
  const entries = observations.map(({topicId, source, locationId, time}) => {
    const key = source + '/' + locationId;
    if (!feedIndex.has(key)) {
      feedIndex.set(key, feeds.length);
      feeds.push([source, locationId]);
    }
    if (!timeIndex.has(time)) {
      timeIndex.set(time, times.length);
      times.push(time);
    }
    return [topicIndex.get(topicId), feedIndex.get(key), timeIndex.get(time)];
  });
  return { feeds, times, entries };
}

export function unpackLiveReport(report) {
  if (!report.firstSightings) return report;
  const { firstSightings, ...rest } = report;
  const { feeds, times, entries } = firstSightings;
  const observations = entries.map(([topic, feed, time]) => ({
    topicId: rest.topics[topic].id,
    source: feeds[feed][0],
    locationId: feeds[feed][1],
    time: times[time]
  }));
  return { ...rest, observations };
}
