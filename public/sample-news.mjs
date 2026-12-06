// Fictional newsrooms and headlines for the offline demo. They have no article URLs.
const outlets = [
  { id: 'demo-pacific', name: 'Pacific Demo Desk', country: 'CA' },
  { id: 'demo-lakes', name: 'Great Lakes Demo Desk', country: 'US' },
  { id: 'demo-capital', name: 'Capital Demo Desk', country: 'CA' },
];

function time(clock, day = '2026-12-01') {
  return new Date(day + 'T' + clock + ':00-05:00').toISOString();
}

function headline(id, outletId, title, publishedAt, firstSeenAt) {
  return { id, outletId, title, publishedAt, firstSeenAt, url: null };
}

const headlines = [
  headline('sample-winter', 'demo-capital', 'Winter storm delays the evening commute in Ottawa',
    time('16:08'), time('16:15')),
  headline('sample-bookmobile', 'demo-lakes', 'A neighbourhood bookmobile adds a Saturday stop',
    null, time('14:45')),
  headline('sample-aurora-ontario', 'demo-capital', 'Northern lights draw Ontario skywatchers out after dark',
    time('12:40'), time('12:45')),
  headline('sample-moon-radio', 'demo-lakes', 'Moon mission radio check reaches a classroom in Florida',
    time('11:20'), time('11:30')),
  headline('sample-soccer', 'demo-capital', 'World Cup draw brings supporters together in Toronto',
    time('10:12'), time('10:15')),
  headline('sample-aurora-photos', 'demo-pacific', 'Northern lights turn the sky green over British Columbia',
    time('08:36'), time('08:45')),
  headline('sample-moon-countdown', 'demo-lakes', 'Moon mission countdown begins on the Florida coast',
    time('08:05'), time('08:15')),
  headline('sample-library', 'demo-pacific', 'A coastal library opens its map collection to visitors',
    time('17:25', '2026-11-30'), time('17:30', '2026-11-30')),
];

export const SAMPLE_NEWS = { outlets, headlines };
