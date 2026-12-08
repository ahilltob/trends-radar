// Index each downloaded report once. Replay interactions only need the selected
// topic's sightings, even when the report spans thousands of other stories.
export function indexReport(data) {
  const rows = data.observations.map(row => ({...row, at:Date.parse(row.time)}));
  if (rows.some((row, i) => i > 0 && row.at < rows[i - 1].at)) rows.sort((a, b) => a.at - b.at);
  const byTopic = new Map(), firstX = new Map(), recordedIds = new Set();
  for (const row of rows) {
    if (!byTopic.has(row.topicId)) byTopic.set(row.topicId, []);
    byTopic.get(row.topicId).push(row);
    recordedIds.add(row.locationId);
    if (row.source === 'x' && !firstX.has(row.topicId)) firstX.set(row.topicId, row.at);
  }
  return {
    rows, byTopic, firstX, recordedIds,
    topics:new Map(data.topics.map(topic => [topic.id, topic])),
    locations:new Map(data.locations.map(location => [location.id, location]))
  };
}

export function firstReplaySighting(rows, locations, {source='both', country='all', kinds=null}={}) {
  const first = rows?.find(row => {
    const place = locations.get(row.locationId);
    return place && (source==='both' || row.source===source) &&
      (country==='all' || place.country===country) && (!kinds || kinds.includes(place.kind));
  });
  // Empty layers can still be compared against the topic's recorded timeline.
  return first?.at ?? rows?.[0]?.at;
}
