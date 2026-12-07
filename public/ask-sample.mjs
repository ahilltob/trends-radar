import { SAMPLE, sampleRankHistory } from './sample.mjs';
import { SAMPLE_NEWS } from './sample-news.mjs';

const clock = new Intl.DateTimeFormat('en-US', {hour:'numeric', minute:'2-digit', timeZone:'America/Toronto'});
const timeLabel = time => clock.format(new Date(time)) + ' ET';
const sourceName = {google:'Google', x:'X'};
const fold = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();
const contains = (text, term) => (' ' + text + ' ').includes(' ' + fold(term) + ' ');
const locations = new Map(SAMPLE.locations.map(location => [location.id, location]));
const outletNames = new Map(SAMPLE_NEWS.outlets.map(outlet => [outlet.id, outlet.name]));
const topicAliases = {
  aurora:['aurora', 'aurora borealis', 'northernlights'], soccer:['worldcupdraw', 'soccer'],
  moon:['lunar mission', 'moonmission'], storm:['winterstorm'], film:['boxofficeweekend', 'box office']
};
const findTopic = question => SAMPLE.topics.find(topic => [topic.title, ...topicAliases[topic.id]]
  .some(alias => contains(question, alias)));
const describeFeed = location => location.name + (location.kind === 'metro' ? ' metro' : '') + ' ' + sourceName[location.source];
const notice = 'Fictional sample records · offline answer';
const result = (answer, sources = []) => ({mode:'sample', answer, sources, notice});

function findPlaces(question) {
  const hits = SAMPLE.locations.filter(location => contains(question, location.name) ||
    (location.kind === 'country' && location.country === 'US' && /\b(u s|usa|united states of america)\b/.test(question)));
  // Québec City and New York City have names that contain another place name.
  return hits.filter(location => !hits.some(other => other.name !== location.name &&
    contains(fold(other.name), location.name)));
}

function selectFeeds(question, context) {
  const explicit = findPlaces(question);
  const selected = locations.get(context.placeId);
  const targets = explicit.length ? explicit : selected ? [selected] :
    SAMPLE.locations.filter(loc => loc.kind === 'country' && loc.country === context.country);
  const mentionsGoogle = /\bgoogle\b/.test(question);
  const mentionsX = /\b(x|twitter)\b/.test(question);
  const both = /\bboth\b/.test(question) || (mentionsGoogle && mentionsX);
  const source = both ? 'both' : mentionsGoogle ? 'google' : mentionsX ? 'x' : context.source || 'both';
  const broader = /\b(across|throughout|anywhere|regions|cities|places)\b/.test(question) ||
    (!explicit.length && !selected);
  return SAMPLE.locations.filter(loc => (source === 'both' || loc.source === source) &&
    (!targets.length || targets.some(place => {
      if (loc.id === place.id || (loc.kind === 'country' && loc.country === place.id)) return true;
      if (place.kind === 'country') return loc.country === place.country && (broader || loc.kind === 'country');
      return broader && (loc.regionId === place.id || loc.regionIds?.includes(place.id));
    })));
}

function evidenceList() {
  const sources = [];
  return { sources, cite(item) { sources.push(item); return '[' + sources.length + ']'; } };
}

function feedSource(row, title) {
  return {title, topicId:row.topicId, time:row.time, placeId:row.locationId, source:row.source};
}

function topicAnswer(topic, feeds, asOf, question) {
  const evidence = evidenceList();
  const feedIds = new Set(feeds.map(feed => feed.id));
  const sightings = SAMPLE.observations.filter(row => row.topicId === topic.id && row.time <= asOf && feedIds.has(row.locationId));
  const explanation = /\b(why|cause|caused|reason|happen|happened|explain|headlines?|articles?|reported|published|news|coverage)\b/.test(question);
  const lines = [];
  if (sightings.length) {
    // Include each source's earliest entry even if many Google feeds appeared first.
    const firstPerSource = [...new Set(sightings.map(row => row.source))]
      .map(source => sightings.find(row => row.source === source));
    const shown = [...new Set([...firstPerSource, ...sightings])].slice(0, explanation ? 2 : 6)
      .sort((left,right) => left.time.localeCompare(right.time));
    lines.push(topic.title + ' appeared in ' + sightings.length + ' selected sample ' +
      (sightings.length === 1 ? 'feed' : 'feeds') + ' by ' + timeLabel(asOf) + '.');
    lines.push(shown.map(row => {
      const title = describeFeed(locations.get(row.locationId)) + ' · ' + timeLabel(row.time);
      return title + ' ' + evidence.cite(feedSource(row, title));
    }).join('\n'));
  } else {
    lines.push('I found no sighting of ' + topic.title + ' in the selected sample feeds by ' + timeLabel(asOf) + '.');
  }
  if (explanation) {
    // Headline discovery and the trend used for a match must both be visible.
    const stories = SAMPLE_NEWS.headlines.filter(article => article.firstSeenAt <= asOf &&
      (!article.publishedAt || article.publishedAt <= asOf) &&
      article.matchReviews.some(review => review.topicId === topic.id && review.verdict === 'match' && review.seenAt <= asOf))
      .sort((a,b) => (a.publishedAt ?? a.firstSeenAt).localeCompare(b.publishedAt ?? b.firstSeenAt)).slice(0,2);
    for (const story of stories) {
      const when = story.publishedAt ?? story.firstSeenAt;
      const title = outletNames.get(story.outletId) + ' · ' + story.title;
      const cite = evidence.cite({title, topicId:topic.id, time:when});
      lines.push(outletNames.get(story.outletId) + (story.publishedAt ? ' published' : ' was first seen with') +
        ' “' + story.title + '” at ' + timeLabel(when) + '. ' + cite);
    }
    lines.push(stories.length ? 'That coverage is a possible explanation. The feeds record when people paid attention, but give no reason for an individual search or post.' :
      'I found no linked sample headline available by that time to explain the attention.');
  }
  return result(lines.join('\n\n'), evidence.sources);
}

function rankedAnswer(feeds, asOf, rising) {
  const visible = new Set(feeds.map(feed => feed.id));
  const evidence = evidenceList();
  const best = [];
  for (const topic of SAMPLE.topics) {
    const ranked = [];
    for (const track of sampleRankHistory(topic.id).feeds) {
      if (!visible.has(track.locationId)) continue;
      const index = track.snapshots.findLastIndex(row => row.time <= asOf);
      const poll = track.snapshots[index];
      if (poll?.rank == null) continue;
      const previous = track.snapshots[index - 1];
      if (rising && (previous?.rank == null || previous.rank <= poll.rank)) continue;
      ranked.push({...poll, previous, gain:(previous?.rank ?? poll.rank) - poll.rank,
        locationId:track.locationId, source:track.source, topicId:topic.id});
    }
    ranked.sort((a,b) => (rising ? b.gain - a.gain : 0) || a.rank - b.rank || b.time.localeCompare(a.time));
    if (ranked.length) best.push({topic, row:ranked[0]});
  }
  best.sort((a,b) => (rising ? b.row.gain - a.row.gain : 0) || a.row.rank - b.row.rank || a.topic.title.localeCompare(b.topic.title));
  if (!best.length) return result((rising ? 'I found no sample topics that moved up between the last two checks' :
    'I found no ranked sample topics') + ' for the selected feeds by ' + timeLabel(asOf) + '.');
  const rows = best.map(({topic, row}) => {
    const title = describeFeed(locations.get(row.locationId)) + ' · ' + timeLabel(row.time);
    if (rising) {
      const previousTitle = describeFeed(locations.get(row.locationId)) + ' · ' + timeLabel(row.previous.time);
      const previous = evidence.cite(feedSource({...row, time:row.previous.time}, previousTitle));
      const current = evidence.cite(feedSource(row, title));
      return topic.title + ' moved from #' + row.previous.rank + ' ' + previous + ' to #' + row.rank +
        ' ' + current + ' in the ' + describeFeed(locations.get(row.locationId)) + ' feed.';
    }
    return topic.title + ' reached #' + row.rank + ' in the ' + title + ' sample poll. ' + evidence.cite(feedSource(row, title));
  });
  return result((rising ? 'Here are the largest moves up for each demo topic between consecutive feed checks by ' :
    'Here is the best position for each demo topic in the latest available polls by ') +
    timeLabel(asOf) + '.\n\n' + rows.join('\n'), evidence.sources);
}

export function answerSampleAsk({question, context = {}, history = []}) {
  const q = fold(question);
  const cursor = context.mode === 'replay' ? Date.parse(context.asOf) : Date.parse(SAMPLE.end);
  if (!Number.isFinite(cursor)) return result('Select a valid point on the replay timeline and try again.');
  const asOf = new Date(Math.min(cursor, Date.parse(SAMPLE.end))).toISOString();
  const feeds = selectFeeds(q, context);
  const explicitTopic = findTopic(q);
  const rising = /\b(picking up|rising|climbing|moving up)\b/.test(q);
  const overview = rising || /\b(what s trending|what is trending|what ranked|what topics|which topics|top trends|top topics|highest|overview)\b/.test(q);
  if (overview && !explicitTopic) return rankedAnswer(feeds, asOf, rising);
  const prior = history.filter(turn => turn.role === 'user').map(turn => findTopic(fold(turn.content))).filter(Boolean).at(-1);
  const topic = explicitTopic ?? SAMPLE.topics.find(t => t.id === context.topicId) ?? prior;
  const topicRequest = /^(why|when|where|which|did|was|is|how|what about|show|compare|explain|headlines?|tell me|had|has|any news)\b/.test(q);
  const refersToTopic = explicitTopic || /\b(this|it|that|topic|story|before google|before x)\b/.test(q) ||
    (q.startsWith('what about ') && findPlaces(q).length) || q === 'why';
  if (topic && (q === fold(topic.title) || (topicRequest && refersToTopic))) return topicAnswer(topic, feeds, asOf, q);
  if (/\b(trends|trending|ranked|ranking|popular|searching|look up)\b/.test(q) && !topic)
    return rankedAnswer(feeds, asOf);
  return result('The offline demo can compare saved feed times, list ranked sample topics, and show related headlines. Try “Where has Moon mission shown up?” or “What ranked highest in Canada?”');
}
