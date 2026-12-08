import { GOOGLE_CATALOG } from '../public/geo/places.mjs';

const subdivisions = new Map(GOOGLE_CATALOG.filter(place =>
  ['province','territory','state','district'].includes(place.kind)).map(place => [place.id,place]));
const normalized = name => String(name || '').normalize('NFKD').replace(/\p{M}/gu,'')
  .toLowerCase().replace(/[^a-z\d]+/g,' ').trim();

const localNames = {
  'x-new-york-city':['New York','Manhattan','Brooklyn','Queens','Bronx','The Bronx','Staten Island'],
  'x-dallas-fort-worth':['Dallas','Fort Worth'],
  'x-washington-dc':['Washington']
};
const cityNames = city => [...new Set([city.name,...(city.aliases || []),...(localNames[city.id] || [])])];

export function regionalPostPlace(feedId, requestedId, locations) {
  const feed = locations.find(place => place.id === feedId);
  if (!feed) return null;
  const id = requestedId || feed.id;
  const selected = subdivisions.get(id) ||
    locations.find(place => place.id === id || (place.kind === 'country' && place.country === id));
  if (!selected || selected.country !== feed.country) return null;
  if (feed.kind === 'city' && selected.id !== feed.id && selected.id !== feed.regionId) return null;
  return selected;
}

export function regionalPostQuery(topic, region) {
  if (!region || typeof topic !== 'string') throw Object.assign(new Error('Select a topic and post region.'),{status:400});
  const literal = topic.normalize('NFKC').replace(/["\\\p{Cc}]/gu,' ').replace(/\s+/gu,' ').trim();
  if (!literal) throw Object.assign(new Error('No searchable X topic was supplied.'),{status:400});
  const term = /^#[\p{L}\p{N}_]+$/u.test(literal) ? literal : '"'+literal+'"';
  const country = term + ' place_country:' + region.country;
  // X has no province/state operator. Check every candidate's actual X tag,
  // including towns that have no corresponding trend feed on the map.
  let filter = country;
  if (region.kind === 'city') {
    const terms = cityNames(region).map(name=>'place:"'+name+'"');
    const city = country + ' ' + (terms.length === 1 ? terms[0] : '('+terms.join(' OR ')+')');
    if ((city+' -is:retweet').length <= 512) filter = city;
  }
  const query = filter+' -is:retweet';
  if (query.length > 512) throw Object.assign(new Error('This topic is too long for a regional X search.'),{status:400});
  return query;
}

export function matchesRegionalPlace(place, region) {
  if (!place?.id || place.country_code !== region.country) return false;
  if (region.kind === 'country') return true;
  const subdivision = region.kind === 'city' ? subdivisions.get(region.regionId) : region;
  const regionNames = [normalized(subdivision.name),normalized(subdivision.id.split('-')[1])];
  const names = String(place.full_name || '').split(',').map(normalized);
  const type = normalized(place.place_type);
  if (region.kind !== 'city' && type === 'admin' && regionNames.includes(normalized(place.name))) return true;
  // "New York, NY" and "Cambridge, Ontario" carry a subdivision suffix.
  // A city name shared by two states, or an ambiguous unexpanded place, cannot qualify.
  const subdivisionAt = names.findIndex((name,i)=>i > 0 && regionNames.includes(name));
  if (subdivisionAt < 0) return false;
  if (region.kind !== 'city') return true;
  const accepted = cityNames(region).map(normalized);
  return (type === 'city' && accepted.includes(normalized(place.name))) ||
    (['city','neighborhood','poi'].includes(type) && names.slice(0,subdivisionAt).some(name=>accepted.includes(name)));
}
