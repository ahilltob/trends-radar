import { GOOGLE_CATALOG } from './geo/places.mjs';
import { CITY_REGIONS } from './places.mjs';

// This authored dataset is fictional. It loads locally and makes no API requests.
const date = '2026-12-01';
const at = clock => new Date(date + 'T' + clock + ':00-05:00').toISOString();

const stories = [
  ['aurora', 'Northern lights', 'Science & nature', 'Follow searches for the aurora and the city feeds where skywatchers joined the conversation.'],
  ['soccer', 'World Cup draw', 'Sports', 'Compare the first searches for the draw with the cities where supporters discussed the matchups.'],
  ['moon', 'Moon mission', 'Space', 'Track interest in a lunar mission across regional search feeds and city conversations.'],
  ['storm', 'Winter storm', 'Weather', 'See when searches and conversations about a winter storm first appeared in each feed.'],
  ['film', 'Box office weekend', 'Entertainment', 'Replay the weekend box office story through regional search trends and city conversations.'],
];
const topics = stories.map(([id, title, category, description]) => ({
  id, title, category, description, image: '/images/' + id + '.jpg',
}));

const googleLocations = GOOGLE_CATALOG.map(location => ({...location, source:'google'}));

const xCoverage = [
  ['vancouver', 'Vancouver', 'CA', 49.28, -123.12],
  ['calgary', 'Calgary', 'CA', 51.04, -114.07],
  ['edmonton', 'Edmonton', 'CA', 53.55, -113.49],
  ['winnipeg', 'Winnipeg', 'CA', 49.90, -97.14],
  ['toronto', 'Toronto', 'CA', 43.65, -79.38],
  ['ottawa', 'Ottawa', 'CA', 45.42, -75.70],
  ['montreal', 'Montréal', 'CA', 45.50, -73.57],
  ['quebec-city', 'Québec City', 'CA', 46.81, -71.21],
  ['seattle', 'Seattle', 'US', 47.61, -122.33],
  ['san-francisco', 'San Francisco', 'US', 37.77, -122.42],
  ['los-angeles', 'Los Angeles', 'US', 34.05, -118.24],
  ['denver', 'Denver', 'US', 39.74, -104.99],
  ['dallas-fort-worth', 'Dallas–Fort Worth', 'US', 32.82, -97.04],
  ['minneapolis', 'Minneapolis', 'US', 44.98, -93.27],
  ['chicago', 'Chicago', 'US', 41.88, -87.63],
  ['detroit', 'Detroit', 'US', 42.33, -83.05],
  ['atlanta', 'Atlanta', 'US', 33.75, -84.39],
  ['miami', 'Miami', 'US', 25.76, -80.19],
  ['washington-dc', 'Washington, D.C.', 'US', 38.91, -77.04],
  ['boston', 'Boston', 'US', 42.36, -71.06],
  ['new-york-city', 'New York City', 'US', 40.71, -74.01],
];
const xCities = xCoverage.map(([slug, name, country, lat, lon]) => ({
  id:'x-' + slug, name, kind:'city', country, lat, lon, source:'x',
  regionId:CITY_REGIONS['x-' + slug]
}));
const xCountries = googleLocations.filter(location => location.kind === 'country').map(location => ({
  ...location, id:'x-' + location.country.toLowerCase(), source:'x'
}));
const locations = [...googleLocations, ...xCountries, ...xCities];

// Entries represent our first observation in a feed. A region and a nearby
// metro have separate entries because they are independent feeds.
const schedules = {
  aurora: {
    google: [
      ['08:00', 'CA-BC'], ['08:45', 'US-WA'], ['09:30', 'CA-AB'],
      ['10:15', 'CA'], ['10:45', 'US-CO'], ['11:15', 'US-MN'],
      ['12:00', 'US'], ['12:30', '505'], ['13:00', 'CA-ON'],
      ['13:45', 'CA-MB'], ['14:30', 'CA-QC'], ['15:00', '751'], ['15:30', 'US-IL'],
      ['16:45', 'US-NY'], ['17:30', '819'],
    ],
    x: [
      ['09:00', 'edmonton'], ['10:00', 'vancouver'], ['11:00', 'winnipeg'],
      ['11:00', 'seattle'], ['12:00', 'minneapolis'], ['13:00', 'toronto'],
      ['14:00', 'calgary'], ['15:00', 'chicago'], ['15:00', 'ottawa'],
      ['16:00', 'quebec-city'], ['17:00', 'detroit'], ['18:00', 'boston'],
      ['14:00', 'ca'], ['15:00', 'us'],
    ],
  },
  soccer: {
    google: [
      ['08:15', 'US-TX'], ['09:00', '803'], ['09:45', 'CA-ON'], ['10:30', 'US'],
      ['11:30', 'CA-BC'], ['12:15', 'US-GA'], ['13:15', 'CA'], ['14:45', '501'],
      ['15:15', '623'], ['16:00', 'US-FL'], ['16:30', '524'], ['17:45', 'US-WA'],
    ],
    x: [
      ['09:00', 'los-angeles'], ['10:00', 'dallas-fort-worth'], ['11:00', 'toronto'],
      ['12:00', 'miami'], ['13:00', 'vancouver'], ['14:00', 'atlanta'],
      ['15:00', 'new-york-city'], ['16:00', 'seattle'], ['18:00', 'montreal'],
      ['11:00', 'us'], ['12:00', 'ca'],
    ],
  },
  moon: {
    google: [
      ['08:30', 'US-FL'], ['09:00', 'US-TX'], ['09:30', 'US'], ['10:15', '528'], ['10:45', '807'],
      ['11:15', 'CA-QC'], ['12:45', '511'], ['13:30', 'CA'], ['14:15', 'US-CO'],
      ['15:45', 'CA-AB'], ['17:15', '506'],
    ],
    x: [
      ['09:00', 'miami'], ['10:00', 'washington-dc'], ['11:00', 'san-francisco'],
      ['12:00', 'montreal'], ['13:00', 'denver'], ['14:00', 'ottawa'],
      ['15:00', 'dallas-fort-worth'], ['16:00', 'boston'], ['17:00', 'calgary'],
      ['12:00', 'us'], ['15:00', 'ca'],
    ],
  },
  storm: {
    google: [
      ['08:00', 'US-MN'], ['08:45', 'CA-MB'], ['09:00', '613'], ['09:30', '602'], ['10:30', 'CA-ON'],
      ['11:15', '505'], ['12:00', 'US'], ['12:45', 'CA'], ['14:15', 'CA-QC'],
      ['15:30', 'US-NY'], ['17:30', '506'],
    ],
    x: [
      ['08:00', 'winnipeg'], ['09:00', 'minneapolis'], ['10:00', 'chicago'],
      ['11:00', 'detroit'], ['12:00', 'ottawa'], ['13:00', 'montreal'],
      ['14:00', 'quebec-city'], ['16:00', 'new-york-city'], ['18:00', 'boston'],
      ['11:00', 'ca'], ['13:00', 'us'],
    ],
  },
  film: {
    google: [
      ['08:15', '803'], ['09:15', 'US-CA'], ['10:00', 'CA-BC'], ['10:45', '501'],
      ['11:45', 'US'], ['12:30', 'CA-ON'], ['13:45', 'CA-QC'], ['14:30', 'CA'],
      ['15:15', '602'], ['16:45', 'US-GA'], ['17:45', '807'],
    ],
    x: [
      ['09:00', 'los-angeles'], ['10:00', 'new-york-city'], ['11:00', 'vancouver'],
      ['12:00', 'toronto'], ['13:00', 'san-francisco'], ['14:00', 'chicago'],
      ['15:00', 'atlanta'], ['16:00', 'montreal'], ['17:00', 'denver'],
      ['14:00', 'us'], ['16:00', 'ca'],
    ],
  },
};

const firstSightings = topics.flatMap(({id, title}) =>
  Object.entries(schedules[id]).flatMap(([source, sightings]) =>
    sightings.map(([clock, place]) => ({
      source, locationId: source === 'x' ? 'x-' + place : place, topicId: id,
      title, time: at(clock),
    }))
  )
);

// The final sample poll is independent of the historical first sightings.
// Row order is the authored 6 p.m. ranking; a past sighting may have dropped
// out by this snapshot. Only demo places have a populated sample list.
const asOf = at('18:00');
const finalRankings = {
  CA:['aurora','storm','soccer','film','moon'], US:['soccer','moon','aurora','storm','film'],
  'CA-BC':['aurora','film','soccer'], 'CA-AB':['moon','aurora'], 'CA-MB':['storm','aurora'],
  'CA-ON':['aurora','film','storm'], 'CA-QC':['storm','moon','aurora','film'],
  'US-WA':['soccer','aurora'], 'US-CA':['film'], 'US-CO':['moon','aurora'],
  'US-MN':['storm','aurora'], 'US-IL':['aurora'], 'US-TX':['soccer','moon'],
  'US-GA':['film','soccer'], 'US-FL':['soccer','moon'], 'US-NY':['storm','aurora'],
  '505':['aurora','storm'], '501':['soccer','film'], '803':['film','soccer'],
  '807':['film','moon'], '602':['storm','film'], '819':['aurora'], '511':['moon'], '506':['storm','moon'],
  '751':['aurora'], '623':['soccer'], '524':['soccer'], '528':['moon'], '613':['storm'],
  'x-ca':['aurora','soccer','storm'], 'x-us':['moon','soccer','film','aurora'],
  'x-vancouver':['aurora','soccer','film'], 'x-calgary':['moon','aurora'], 'x-edmonton':['aurora'],
  'x-winnipeg':['storm','aurora'], 'x-toronto':['aurora','soccer','film'], 'x-ottawa':['storm','moon','aurora'],
  'x-montreal':['soccer','storm','film'], 'x-quebec-city':['aurora','storm'], 'x-seattle':['soccer','aurora'],
  'x-san-francisco':['film','moon'], 'x-los-angeles':['soccer','film'], 'x-denver':['film','moon'],
  'x-dallas-fort-worth':['moon','soccer'], 'x-minneapolis':['aurora','storm'], 'x-chicago':['film','aurora','storm'],
  'x-detroit':['aurora','storm'], 'x-atlanta':['film','soccer'], 'x-miami':['soccer','moon'],
  'x-washington-dc':['moon'], 'x-boston':['storm','aurora','moon'], 'x-new-york-city':['soccer','film','storm']
};
const hashtags = {aurora:'#NorthernLights',soccer:'#WorldCupDraw',moon:'#MoonMission',storm:'#WinterStorm',film:'#BoxOfficeWeekend'};
const topicNames = new Map(topics.map(topic => [topic.id,topic.title]));
const latestFeeds = locations.filter(location => finalRankings[location.id]).map(location => ({
  source:location.source, locationId:location.id, time:asOf,
  rows:finalRankings[location.id].map((topicId,index) => ({
    topicId, title:location.source === 'x' ? hashtags[topicId] : topicNames.get(topicId), rank:index+1
  }))
}));

// Each path starts at the story's first appearance in that feed. Only our five
// demo stories are tracked here; other entries account for the remaining slots.
const rankPaths = {
  google: {
    aurora:[10,7,4,2,1,3,6], soccer:[7,5,4,2,1,5], moon:[9,6,4,3,2,5],
    storm:[5,2,1,3,4,8], film:[8,6,3,2,5,9],
  },
  x: {
    aurora:[37,18,6,2,1,8], soccer:[14,6,2,4,13], moon:[23,13,5,1,7],
    storm:[11,4,1,7,16], film:[28,16,8,3,6],
  },
};
const torontoAurora = [10,1,null,6,2,1];
const observations = [];
const histories = new Map(topics.map(({id}) => [id, { topicId:id, feeds:[] }]));
const startTime = Date.parse(at('08:00'));
const endTime = Date.parse(asOf);

for (const {id:locationId, source} of locations) {
  const starting = firstSightings.filter(row => row.locationId === locationId);
  if (!starting.length) continue;
  const step = (source === 'google' ? 15 : 60) * 60_000;
  const tracks = starting.map(sighting => {
    const track = {source, locationId, snapshots:[]};
    histories.get(sighting.topicId).feeds.push(track);
    const path = locationId === 'x-toronto' && sighting.topicId === 'aurora'
      ? torontoAurora : rankPaths[source][sighting.topicId];
    return {sighting, path, firstTime:Date.parse(sighting.time), track};
  });
  for (let tick = startTime; tick <= endTime; tick += step) {
    const time = new Date(tick).toISOString();
    const final = tick === endTime ? finalRankings[locationId] : null;
    const total = final ? final.length : (source === 'google' ? 10 : 50);
    const open = Array.from({length:total}, (_, i) => i + 1);
    for (const {sighting, path, firstTime, track} of tracks) {
      let rank = null;
      if (final) {
        const position = final.indexOf(sighting.topicId);
        if (position >= 0) rank = position + 1;
      } else if (tick >= firstTime) {
        const stepsSinceFirst = (tick - firstTime) / step;
        const preferred = path[Math.min(stepsSinceFirst, path.length - 1)];
        if (preferred != null) {
          // Simultaneous stories occupy distinct slots in this sample poll.
          rank = open.reduce((best, n) => Math.abs(n-preferred) < Math.abs(best-preferred) ? n : best);
          open.splice(open.indexOf(rank), 1);
        }
      }
      track.snapshots.push({time, rank, total});
      if (tick === firstTime) observations.push({...sighting, rank});
    }
  }
}
observations.sort((a,b) => a.time.localeCompare(b.time));

export function sampleRankHistory(topicId) {
  return histories.get(topicId) ?? {topicId, feeds:[]};
}

export const SAMPLE = {
  mode:'sample', asOf, topics, locations, observations, latestFeeds,
  start:at('08:00'), end:asOf, initialTime:at('13:00')
};

// Invented excerpts for the offline demo. These identities are display labels,
// with no profile or post URLs and no connection to real social accounts.
const excerpts = {
  aurora: [
    ['09:04', 'x-edmonton', 'The camera picked up the green before I could see it with my eyes.'],
    ['11:12', 'x-seattle', 'Our whole group chat is comparing northern lights photos this morning.'],
    ['13:06', 'x-toronto', 'That purple band above the trees was my favourite part of the display.'],
  ],
  soccer: [
    ['09:09', 'x-los-angeles', 'I drew out the groups on paper and suddenly every match feels essential.'],
    ['11:07', 'x-toronto', 'We are already comparing routes between the host cities.'],
    ['13:18', 'x-vancouver', 'Everyone at lunch has a different group they want to watch.'],
  ],
  moon: [
    ['09:05', 'x-miami', 'The view of the Moon from the livestream has taken over our break room.'],
    ['11:02', 'x-washington-dc', 'I pulled out my old Moon atlas to follow the mission discussion.'],
    ['13:08', 'x-ottawa', 'My favourite part was seeing the craters labelled on the lunar map.'],
  ],
  storm: [
    ['08:14', 'x-ottawa', 'The snow has covered the tracks I made on the way to the bus stop.'],
    ['10:08', 'x-toronto', 'The view down our street looks completely different this morning.'],
    ['13:16', 'x-new-york-city', 'The neighbourhood chat has become a collection of snowy window photos.'],
  ],
  film: [
    ['09:11', 'x-new-york-city', 'I did not expect that second weekend to be so busy at the theatre.'],
    ['11:21', 'x-los-angeles', 'The late showing was still full when the credits rolled.'],
    ['13:09', 'x-toronto', 'Comparing box office predictions with the friends I saw the film with.'],
  ],
};
export const SAMPLE_POSTS = Object.fromEntries(Object.entries(excerpts).map(([topicId, rows]) => [
  topicId, rows.map(([clock, placeId, text], i) => ({
    id: 'sample-' + topicId + '-' + (i + 1),
    author: 'Sample contributor ' + (i + 1), username: 'sample_' + (i + 1),
    placeId, text, createdAt: at(clock),
  })),
]));

export function samplePostsForPlace(topicId, placeId, cutoff) {
  const selected = placeId === 'x-ca' ? 'CA' : placeId === 'x-us' ? 'US' : placeId;
  return (SAMPLE_POSTS[topicId] || []).filter(post => {
    const region = CITY_REGIONS[post.placeId];
    return post.createdAt <= cutoff && (!selected || selected === post.placeId || selected === region || selected === region?.slice(0,2));
  });
}
