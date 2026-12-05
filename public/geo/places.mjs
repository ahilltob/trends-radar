// Bundled Google Trending Now location catalog. Country and subdivision codes are ISO.
// Both live collection and the offline map use these 13 U.S. metro markets.
const locations = [
  ["CA", "Canada", "country", "CA", 58, -99],
  ["US", "United States", "country", "US", 38.5, -98],
  ["CA-BC", "British Columbia", "province", "CA", 54.1, -124.9],
  ["CA-AB", "Alberta", "province", "CA", 54.3, -114.8],
  ["CA-SK", "Saskatchewan", "province", "CA", 54, -106],
  ["CA-MB", "Manitoba", "province", "CA", 54.5, -98],
  ["CA-ON", "Ontario", "province", "CA", 50.1, -85.5],
  ["CA-QC", "Québec", "province", "CA", 52, -72],
  ["CA-NB", "New Brunswick", "province", "CA", 46.6, -66.4],
  ["CA-NS", "Nova Scotia", "province", "CA", 45.1, -63.4],
  ["CA-PE", "Prince Edward Island", "province", "CA", 46.39, -63.25],
  ["CA-NL", "Newfoundland and Labrador", "province", "CA", 53.1, -60.7],
  ["CA-YT", "Yukon", "territory", "CA", 63.6, -136.4],
  ["CA-NT", "Northwest Territories", "territory", "CA", 64.7, -121.6],
  ["CA-NU", "Nunavut", "territory", "CA", 66.5, -93],
  ["US-AL", "Alabama", "state", "US", 32.8, -86.8],
  ["US-AK", "Alaska", "state", "US", 64.2, -152],
  ["US-AZ", "Arizona", "state", "US", 34.2, -111.7],
  ["US-AR", "Arkansas", "state", "US", 34.9, -92.4],
  ["US-CA", "California", "state", "US", 37.2, -119.7],
  ["US-CO", "Colorado", "state", "US", 39, -105.5],
  ["US-CT", "Connecticut", "state", "US", 41.6, -72.7],
  ["US-DE", "Delaware", "state", "US", 39, -75.5],
  ["US-DC", "District of Columbia", "district", "US", 38.91, -77.02],
  ["US-FL", "Florida", "state", "US", 28.3, -81.7],
  ["US-GA", "Georgia", "state", "US", 32.6, -83.4],
  ["US-HI", "Hawaii", "state", "US", 20.9, -156.4],
  ["US-ID", "Idaho", "state", "US", 44.2, -114.5],
  ["US-IL", "Illinois", "state", "US", 40, -89.2],
  ["US-IN", "Indiana", "state", "US", 39.9, -86.3],
  ["US-IA", "Iowa", "state", "US", 42.1, -93.5],
  ["US-KS", "Kansas", "state", "US", 38.5, -98.3],
  ["US-KY", "Kentucky", "state", "US", 37.6, -85.3],
  ["US-LA", "Louisiana", "state", "US", 31, -92],
  ["US-ME", "Maine", "state", "US", 45.3, -69.2],
  ["US-MD", "Maryland", "state", "US", 39.1, -76.8],
  ["US-MA", "Massachusetts", "state", "US", 42.3, -71.8],
  ["US-MI", "Michigan", "state", "US", 43.7, -84.8],
  ["US-MN", "Minnesota", "state", "US", 46.1, -94.3],
  ["US-MS", "Mississippi", "state", "US", 32.7, -89.7],
  ["US-MO", "Missouri", "state", "US", 38.4, -92.5],
  ["US-MT", "Montana", "state", "US", 47, -109.6],
  ["US-NE", "Nebraska", "state", "US", 41.5, -99.8],
  ["US-NV", "Nevada", "state", "US", 39.3, -116.6],
  ["US-NH", "New Hampshire", "state", "US", 43.7, -71.6],
  ["US-NJ", "New Jersey", "state", "US", 40.1, -74.7],
  ["US-NM", "New Mexico", "state", "US", 34.4, -106],
  ["US-NY", "New York", "state", "US", 42.9, -75.5],
  ["US-NC", "North Carolina", "state", "US", 35.6, -79.4],
  ["US-ND", "North Dakota", "state", "US", 47.5, -100.5],
  ["US-OH", "Ohio", "state", "US", 40.4, -82.8],
  ["US-OK", "Oklahoma", "state", "US", 35.6, -97.5],
  ["US-OR", "Oregon", "state", "US", 44, -120.6],
  ["US-PA", "Pennsylvania", "state", "US", 40.9, -77.8],
  ["US-RI", "Rhode Island", "state", "US", 41.7, -71.6],
  ["US-SC", "South Carolina", "state", "US", 33.9, -80.9],
  ["US-SD", "South Dakota", "state", "US", 44.4, -100.2],
  ["US-TN", "Tennessee", "state", "US", 35.9, -86.4],
  ["US-TX", "Texas", "state", "US", 31.5, -99.3],
  ["US-UT", "Utah", "state", "US", 39.3, -111.7],
  ["US-VT", "Vermont", "state", "US", 44.1, -72.7],
  ["US-VA", "Virginia", "state", "US", 37.5, -78.9],
  ["US-WA", "Washington", "state", "US", 47.3, -120.7],
  ["US-WV", "West Virginia", "state", "US", 38.6, -80.7],
  ["US-WI", "Wisconsin", "state", "US", 44.6, -89.8],
  ["US-WY", "Wyoming", "state", "US", 43, -107.6],
  ["501", "New York NY", "metro", "US", 40.71, -74.01],
  ["505", "Detroit MI", "metro", "US", 42.33, -83.05],
  ["506", "Boston MA-Manchester NH", "metro", "US", 42.36, -71.06],
  ["511", "Washington DC (Hagerstown MD)", "metro", "US", 38.91, -77.04],
  ["524", "Atlanta GA", "metro", "US", 33.75, -84.39],
  ["528", "Miami-Ft. Lauderdale FL", "metro", "US", 25.76, -80.19],
  ["602", "Chicago IL", "metro", "US", 41.88, -87.63],
  ["613", "Minneapolis-St. Paul MN", "metro", "US", 44.98, -93.27],
  ["623", "Dallas-Ft. Worth TX", "metro", "US", 32.78, -96.8],
  ["751", "Denver CO", "metro", "US", 39.74, -104.99],
  ["803", "Los Angeles CA", "metro", "US", 34.05, -118.24],
  ["807", "San Francisco-Oakland-San Jose CA", "metro", "US", 37.77, -122.42],
  ["819", "Seattle-Tacoma WA", "metro", "US", 47.61, -122.33],
];

const stateCodes = new Set(locations.filter(row => row[2] === 'state' || row[2] === 'district').map(row => row[0].slice(3)));

// Market labels sometimes name cities in more than one state (e.g. Boston MA-Manchester NH).
// These links support navigation; only the metro feed itself owns its observations.
export const GOOGLE_CATALOG = locations.map(([id, name, kind, country, lat, lon]) => {
  const location = {id, name, kind, country, lat, lon, geo:id};
  if (kind === 'metro') {
    const codes = (name.match(/\b[A-Z]{2}\b/g) || []).filter(code => stateCodes.has(code));
    location.regionIds = [...new Set(codes)].map(code => 'US-' + code);
  }
  return location;
});

const feedIds = new Set(GOOGLE_CATALOG.map(location => location.id));
export function isGoogleFeedId(id) {
  return feedIds.has(id);
}
