import { GOOGLE_CATALOG } from '../public/geo/places.mjs';
import { X_LOCATIONS } from './x.mjs';

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});
const at = value => clock.format(new Date(value)) + ' ET';
const clean = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const inSentence = (sentence, term) => term && (' ' + sentence + ' ').includes(' ' + term + ' ');

function namedPlace(question) {
  const sentence = clean(question);
  if (/\b(?:u\.s\.(?:a\.)?|USA|US)\b/.test(question) || /\bu s(?: a)?\b/.test(sentence)) return 'US';
  const matches = [...GOOGLE_CATALOG, ...X_LOCATIONS].filter(place => inSentence(sentence, clean(place.name)));
  matches.sort((a, b) => b.name.length - a.name.length);
  return matches[0]?.name;
}

function namedTopic(question, topics) {
  const sentence = clean(question);
  let match, length = 2;
  for (const item of topics.values()) {
    const name = clean(item.title);
    if (name.length > length && inSentence(sentence, name)) {
      length = name.length;
      match = item;
    }
  }
  return match;
}

const sourceName = key => key === 'x' ? 'X' : 'Google';

export async function answerFromRecords({ question, history, context, lookup, topics, liveResearchBlocked = false }) {
  const previous = history.filter(turn => turn.role === 'user').at(-1)?.content || '';
  const followup = /^(and\b|what about\b|how about\b|did it\b|where else\b|why\b.*\b(it|this)\b)/i.test(question);
  const topic = namedTopic(question, topics) || (context.topicId && {id:context.topicId,title:context.topicTitle})
    || (followup && namedTopic(previous, topics));
  const explicitPlace = namedPlace(question);
  const place = explicitPlace || context.placeId || (followup && namedPlace(previous)) ||
    (['CA','US'].includes(context.country) ? context.country : undefined);
  const includeNearby = /\b(across|throughout|anywhere|cities|regions|places)\b/i.test(question)
    || Boolean(!explicitPlace && !context.placeId && place === context.country);
  const rising = /\b(rising|climbing|picking up|gaining|rose|risen)\b/i.test(question);
  const hours = /\b(?:last|past)\s+(\d{1,3})\s+hours?\b/i.exec(question)?.[1];
  const from = hours && Number(hours) > 0 ? new Date(Date.parse(context.asOf) - Number(hours) * 3_600_000).toISOString() : undefined;
  const google = /\bgoogle\b/i.test(question), x = /\b(x|twitter)\b/i.test(question);
  const source = google && x ? 'both' : google ? 'google' : x ? 'x' : context.source;
  const sources = [];
  const lines = [];
  function cite(result, row) {
    const item = row.url ? result.sources.find(s => s.url === row.url)
      : result.sources.find(s => s.topicId === row.topicId && s.placeId === row.placeId && s.source === row.source);
    if (!item) return '';
    const i = sources.push(item);
    return ' [' + i + ']';
  }
  const why = /\b(why|reason|cause|explain)\b/i.test(question);
  const headlines = /\b(headlines?|news|publish\w*|reported|articles?)\b/i.test(question);
  const ranks = rising || /\b(top|highest|ranked|trends|trending|popular)\b/i.test(question);
  const wantsHistory = Boolean(topic) && (why || /\b(where|when|first|before|after|appear\w*|show\w*|earlier|history)\b/i.test(question) || followup || !ranks);
  if (why && !topic) {
    lines.push('Which topic should I look up? Select a topic on the map or include its name in your question.');
  } else {
    if (wantsHistory || why) {
      const compare = source === 'both' && /\b(google|x|twitter|both|platforms?)\b/i.test(question);
      const query = {kind:'topic_history', topic:topic.id, place, source, includeNearby, from};
      const results = compare ? await Promise.all(['google','x'].map(s => lookup({...query,source:s}))) : [await lookup(query)];
      const sightings = results.flatMap(result => result.rows.slice(0, compare ? 2 : 5).map(row => ({result,row})))
        .sort((a,b) => a.row.firstSeenAt.localeCompare(b.row.firstSeenAt));
      for (const {row,result} of sightings) {
        lines.push(sourceName(row.source) + ' · ' + row.place + ' first listed “' + row.title + '” at ' + at(row.firstSeenAt) + ' (rank #' + row.firstRank + ').' + cite(result, row));
      }
      if (!sightings.length) lines.push('I found no saved sighting of this topic in the selected feeds by ' + at(context.asOf) + '.');
      else if (compare && results.some(result => !result.rows.length)) {
        const missing = !results[0].rows.length ? 'Google' : 'X';
        lines.push('I found no saved sighting in the selected ' + missing + ' feeds by ' + at(context.asOf) + '.');
      }
    }
    if (headlines || why) {
      const result = await lookup({kind:'headlines', topic:topic?.id, place, source, from});
      for (const row of result.rows.slice(0, 3)) {
        lines.push(row.outlet + ' reported “' + row.title + '”' + (row.publishedAt ? ' at ' + at(row.publishedAt) : '') + '.' + cite(result, row));
      }
      if (!result.rows.length) lines.push('I found no matching saved headline in this time window.');
      if (why && (result.rows.length || !liveResearchBlocked)) {
        lines.push('These records show timing. I can’t establish what caused people to search or post from these records alone.');
      }
    }
    if (!why && !headlines && !wantsHistory && (ranks || place || !context.topicId && /\b(map|feeds?)\b/i.test(question))) {
      const result = await lookup({kind:'place_trends', place, source, includeNearby, from, order:rising ? 'rising' : 'rank'});
      for (const row of result.rows.slice(0, 8)) lines.push('#' + row.rank + ' ' + row.title + ' · ' +
        sourceName(row.source) + ', ' + row.place + ' at ' + at(row.time) +
        (rising ? ', up from #' + row.previousRank + ' at ' + at(row.previousTime) : '') + '.' + cite(result, row));
      if (!result.rows.length) lines.push(rising ? 'I found no rank gains between comparable snapshots in this window.' : 'I found no saved trend list for this selection by ' + at(context.asOf) + '.');
      else lines.unshift(rising ? 'These topics climbed between the first and last available lists in the requested window.' : 'Here are entries from the latest available lists in this selection.');
    }
  }
  if (!lines.length) lines.push('I can look up ranked trends, when a topic first appeared, and saved headlines. Try “What’s trending in Canada?” or select a topic and ask “Where did it show up first?”');
  return {mode:'saved', ...(why && {partial:true}), answer:lines.join('\n\n'), sources};
}
