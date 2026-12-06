// Fictional newsrooms and headlines for the offline demo. They have no article URLs.
import { SAMPLE } from './sample.mjs';

const outlets = [
  { id: 'demo-pacific', name: 'Pacific Demo Desk', country: 'CA' },
  { id: 'demo-lakes', name: 'Great Lakes Demo Desk', country: 'US' },
  { id: 'demo-capital', name: 'Capital Demo Desk', country: 'CA' },
];

function time(clock, day = '2026-12-01') {
  return new Date(day + 'T' + clock + ':00-05:00').toISOString();
}

function reviews(topicId, verdict, reason, articleEvidence) {
  const topicTitle=SAMPLE.topics.find(t=>t.id===topicId).title;
  return ['google','x'].map(source=>{
    const sighting=SAMPLE.observations.find(s=>s.topicId===topicId && s.source===source);
    return {topicId, topicTitle, source, topicContext:null, verdict, reason, articleEvidence,
      trendEvidence:topicTitle, seenAt:sighting.time, locationId:sighting.locationId};
  });
}

function headline(id, outletId, title, publishedAt, firstSeenAt, matchReviews=[], summary=null) {
  return { id, outletId, title, publishedAt, firstSeenAt, url:null, summary, matchReviews };
}

const headlines = [
  headline('sample-winter', 'demo-capital', 'Winter storm delays the evening commute in Ottawa',
    time('16:08'), time('16:15'),reviews('storm','match','The headline describes a winter storm.','Winter storm')),
  headline('sample-bookmobile', 'demo-lakes', 'A neighbourhood bookmobile adds a Saturday stop',
    null, time('14:45')),
  headline('sample-aurora-ontario', 'demo-capital', 'Northern lights draw Ontario skywatchers out after dark',
    time('12:40'), time('12:45'),reviews('aurora','match','Both name the northern lights.','Northern lights')),
  headline('sample-moon-radio', 'demo-lakes', 'Moon mission radio check reaches a classroom in Florida',
    time('11:20'), time('11:30'),reviews('moon','match','The radio check is part of a moon mission.','Moon mission radio check')),
  headline('sample-soccer', 'demo-capital', 'World Cup draw brings supporters together in Toronto',
    time('10:12'), time('10:15'),reviews('soccer','match','The headline names the World Cup draw.','World Cup draw')),
  headline('sample-aurora-photos', 'demo-pacific', 'Green ribbons fill the sky above British Columbia',
    time('08:36'), time('08:45'),reviews('aurora','match','Aurora borealis is another name for the northern lights.','aurora borealis'),
    'Skywatchers photographed the aurora borealis overnight.'),
  headline('sample-moon-countdown', 'demo-lakes', 'Moon mission countdown begins on the Florida coast',
    time('08:05'), time('08:15'),reviews('moon','match','The headline names the moon mission.','Moon mission')),
  headline('sample-library', 'demo-pacific', 'Library holds a prize draw for local readers',
    time('17:25', '2026-11-30'), time('17:30', '2026-11-30'),
    reviews('soccer','different','The library is awarding prizes to readers. The trend names a soccer tournament draw.','prize draw for local readers')),
];

export const SAMPLE_NEWS = { outlets, headlines };
