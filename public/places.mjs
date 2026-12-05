import { GOOGLE_CATALOG, isGoogleFeedId } from './geo/places.mjs';

const metroRegions = new Map(GOOGLE_CATALOG.filter(place => place.kind === 'metro').map(place => [place.id, place.regionIds]));

export const CITY_REGIONS = {
  'x-vancouver':'CA-BC', 'x-calgary':'CA-AB', 'x-edmonton':'CA-AB',
  'x-winnipeg':'CA-MB', 'x-toronto':'CA-ON', 'x-ottawa':'CA-ON',
  'x-montreal':'CA-QC', 'x-quebec-city':'CA-QC', 'x-halifax':'CA-NS',
  'x-seattle':'US-WA', 'x-san-francisco':'US-CA', 'x-los-angeles':'US-CA',
  'x-denver':'US-CO', 'x-dallas-fort-worth':'US-TX', 'x-minneapolis':'US-MN',
  'x-chicago':'US-IL', 'x-detroit':'US-MI', 'x-atlanta':'US-GA',
  'x-miami':'US-FL', 'x-washington-dc':'US-DC', 'x-boston':'US-MA',
  'x-new-york-city':'US-NY'
};

function parentsFor(location) {
  if (location.kind === 'country') return [];
  if (location.kind === 'city') return [location.regionId || CITY_REGIONS[location.id] || location.country];
  if (location.kind === 'metro') return location.regionIds || metroRegions.get(location.id) || [location.country];
  return [location.country];
}

// Google and X can independently cover the same country. A named Google metro
// and a nearby X city have distinct boundaries and remain separate places.
export function buildPlaceIndex(locations) {
  const byId = new Map();
  const feedToPlace = new Map();
  const children = new Map();
  for (const loc of locations) {
    if (!['CA','US'].includes(loc.country) || !['google','x'].includes(loc.source)) continue;
    if (loc.source === 'google' && !isGoogleFeedId(loc.id)) continue;
    if (loc.id === 'x-halifax' && loc.directoryStatus !== 'verified') continue;
    const id = loc.kind === 'country' ? loc.country : loc.id;
    let place = byId.get(id);
    if (!place) {
      const parentIds = parentsFor(loc);
      place = {id, name:loc.name, kind:loc.kind, country:loc.country, lat:loc.lat, lon:loc.lon,
        parentId:parentIds[0] || null, parentIds, feeds:{}};
      byId.set(id,place);
      for (const parent of parentIds) {
        if (!children.has(parent)) children.set(parent,[]);
        children.get(parent).push(place);
      }
    }
    place.feeds[loc.source] = loc;
    feedToPlace.set(loc.id,place);
  }
  for (const subset of children.values()) subset.sort((a,b) => a.name.localeCompare(b.name,'en'));
  return {
    byId, places:[...byId.values()],
    childrenOf: id => children.get(id) || [],
    placeForFeed: id => feedToPlace.get(id),
    ancestorsOf(id) {
      const ancestors = [];
      let place = byId.get(id);
      while (place?.parentId) {
        place = byId.get(place.parentId);
        if (place) ancestors.unshift(place);
      }
      return ancestors;
    }
  };
}
