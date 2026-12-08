const day = 24 * 60 * 60 * 1000;

function words(title) {
  return title.normalize('NFKC')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu,'$1 $2')
    .replace(/(\p{Ll})(\p{Lu})/gu,'$1 $2')
    .toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') || '';
}

// Reverse matchup labels each keep their own records. One of them is enough
// in the short list of links alongside the selected story.
function comparisonKey(title) {
  const parts = title.split(/\s+(?:vs\.?|versus|[-–—])\s+/iu).map(words);
  return parts.length === 2 ? JSON.stringify(parts.sort()) : words(title);
}

export function relatedGoogleTopics(index, topicId, {country='all', preferredCountry=country}={}) {
  const query = words(index.topics.get(topicId)?.title || '');
  if (query.length < 2) return [];
  const inCountry = row => country === 'all' || index.locations.get(row.locationId)?.country === country;
  const observations = index.byTopic.get(topicId) || [];
  const firstX = observations.find(row => row.source === 'x' && inCountry(row)) || observations.find(row => row.source === 'x');
  if (!firstX) return [];
  const matches = [];
  for (const topic of index.topics.values()) {
    if (topic.id === topicId || !(' '+words(topic.title)+' ').includes(' '+query+' ')) continue;
    const sightings = (index.byTopic.get(topic.id) || []).filter(row => row.source === 'google' &&
      inCountry(row) && Math.abs(row.at-firstX.at) <= day && index.locations.has(row.locationId));
    if (!sightings.length) continue;
    const priority = row => {
      const place = index.locations.get(row.locationId);
      return (place.country === preferredCountry ? 2 : 0) + (place.kind === 'country' ? 1 : 0);
    };
    const first = sightings.reduce((best,row) => priority(row)>priority(best) ? row : best);
    matches.push({topicId:topic.id, title:first.title || topic.title, first, place:index.locations.get(first.locationId),
      priority:priority(first), count:sightings.length});
  }
  matches.sort((a,b) => b.priority-a.priority || b.count-a.count || a.title.length-b.title.length || a.first.at-b.first.at);
  const chosen = [], seen = new Set();
  for (const match of matches) {
    const key = comparisonKey(match.title);
    if (seen.has(key)) continue;
    chosen.push(match);
    seen.add(key);
    if (chosen.length === 3) break;
  }
  return chosen;
}
