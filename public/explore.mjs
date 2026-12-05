import { GOOGLE_CATALOG } from './geo/places.mjs';

const provinces = new Set(GOOGLE_CATALOG
  .filter(place => place.country === 'CA' && ['province', 'territory'].includes(place.kind))
  .map(place => place.id));

export function cityInterestSuggestions(provincialRows, cityRows, topics) {
  const names = new Map(topics.map(topic => [topic.id,topic.title]));
  const choices = new Map();
  for (const row of provincialRows) {
    if (!choices.has(row.topicId)) choices.set(row.topicId,{term:row.title, origin:'google'});
  }
  for (const row of cityRows) {
    const existing = choices.get(row.topicId);
    if (existing) {
      if (existing.origin === 'google') existing.origin = 'both';
    } else {
      const title = names.get(row.topicId) || row.title;
      // Convert an X hashtag into an editable search phrase for Google.
      const term = title.startsWith('#') ? title.slice(1).replace(/([\p{Ll}\d])(\p{Lu})/gu,'$1 $2') : title;
      if (term.trim()) choices.set(row.topicId,{term, origin:'x'});
    }
  }
  return [...choices.values()];
}

// Explore ranks places for a supplied search term. Its result is never a feed observation.
export function cityInterestUrl(regionId, term) {
  const query = term.trim();
  if (!provinces.has(regionId) || !query) return '';
  const url = new URL('https://trends.google.com/trends/explore');
  url.search = new URLSearchParams({geo:regionId, date:'now 7-d', q:query, hl:'en'}).toString();
  return url.href;
}
