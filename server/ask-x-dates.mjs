const months = new Map();
const normalize = text => text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
for (const locale of ['en','fr','es','tr']) {
  for (const month of ['short','long']) {
    const format = new Intl.DateTimeFormat(locale,{month,timeZone:'UTC'});
    for (let i=0;i<12;i++) months.set(normalize(format.format(Date.UTC(2026,i,1))).replace(/\.$/u,''),i+1);
  }
}

function calendarDays(text) {
  const dates = [];
  const words = normalize(text);
  for (const [,year,month,day] of words.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/gu)) {
    dates.push({year,month:Number(month),day:Number(day)});
  }
  // Allow both "December 4" and "4 décembre". Record a year only when the source gives one.
  for (const [,name,day,year] of words.matchAll(/\b(\p{L}+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?/gu)) {
    if (months.has(name)) dates.push({year,month:months.get(name),day:Number(day)});
  }
  for (const [,day,name,year] of words.matchAll(/\b(\d{1,2})(?:st|nd|rd|th|er)?\s+(?:de\s+)?(\p{L}+)\.?(?:\s+(?:de\s+)?(\d{4})\b)?/gu)) {
    if (months.has(name)) dates.push({year,month:months.get(name),day:Number(day)});
  }
  return dates;
}

// UTC storage can shift the publisher's calendar day. Resolve "today" only
// against a known date in the passage's own time zone or a date-only byline.
const zones = { et:'America/New_York',ct:'America/Chicago',mt:'America/Denver',pt:'America/Los_Angeles',
  est:'Etc/GMT+5',edt:'Etc/GMT+4',cst:'Etc/GMT+6',cdt:'Etc/GMT+5',mst:'Etc/GMT+7',mdt:'Etc/GMT+6',
  pst:'Etc/GMT+8',pdt:'Etc/GMT+7',utc:'UTC',gmt:'UTC' };
function relativeDates(quote,page) {
  const offsets = new Set();
  if (/\b(?:today|tonight|hoy|bugun|aujourd['’]hui)\b/iu.test(normalize(quote))) offsets.add(0);
  if (/\b(?:yesterday|hier|ayer|dun)\b/iu.test(normalize(quote))) offsets.add(-1);
  if (/\b(?:tomorrow|demain|manana|yarin)\b/iu.test(normalize(quote))) offsets.add(1);
  if (!offsets.size) return [];
  const stamp=page.publishedAt;
  let day;
  if (/^\d{4}-\d\d-\d\d(?:$|T[^ ]+[+-]\d\d:?\d\d$)/u.test(stamp)) day=stamp.slice(0,10);
  else if (Number.isFinite(Date.parse(stamp))) {
    const clocks=[...quote.matchAll(/\b(?:\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?)?|\d{1,2}:\d\d)\s*(EST|EDT|CST|CDT|MST|MDT|PST|PDT|[ECMP]T|UTC|GMT)\b/giu)];
    const zoneIds=new Set(clocks.map(match=>zones[match[1].toLowerCase()]));
    if (zoneIds.size===1) day=new Intl.DateTimeFormat('en-CA',{timeZone:[...zoneIds][0],year:'numeric',month:'2-digit',day:'2-digit'}).format(Date.parse(stamp));
  }
  if (!day || (page.updatedAt && page.updatedAt.slice(0,10)!==stamp.slice(0,10))) return [];
  return [...offsets].flatMap(offset=>calendarDays(new Date(Date.parse(day)+offset*86_400_000).toISOString().slice(0,10)));
}

const generic = new Set(('about after also amid before being because between could during event events from have into its likely might more news over reported said says that their them then there these they this those today tomorrow trend trending update was were what when will with would year yesterday').split(' '));
function eventWords(text) {
  return new Set((normalize(text).match(/\p{L}{3,}/gu)||[]).filter(word=>!months.has(word) && !generic.has(word) && !['the','and','for','are','has','had','may'].includes(word))
    .map(word=>word.replace(/(?:ing|ed|s)$/u,'')));
}

export function supportsReportedDates(claim, articles, scope={}) {
  const claimed = calendarDays(claim.statement);
  if (!claimed.length) return true;
  // One publisher can establish the event dates and a second source its
  // progress. Keep each event's dates together instead of merging calendars.
  const quotes = new Map();
  for (const ref of claim.support) {
    const page = articles[ref.sourceId - 1];
    if (page && !(Date.parse(page.publishedAt)>Date.parse(scope.observedAt))) quotes.set(page,[...(quotes.get(page) || []),ref.quote]);
  }
  if (!quotes.size) return false;
  const anchors = [];
  for (const [page,passages] of quotes) {
    const available = passages.flatMap(p=>[...calendarDays(p),...relativeDates(p,page)]);
    if (claimed.every(date=>available.some(other=>other.month===date.month && other.day===date.day &&
      (!date.year || date.year===other.year)))) anchors.push(passages.join(' '));
  }
  if (!anchors.length) return false;
  if (anchors.length===quotes.size) return true;
  // Multiple articles about the same person can describe different events.
  // A source supplying dates for the others must also identify the event in
  // the proposed sentence. A publisher's dateline alone is insufficient.
  const details=eventWords(claim.statement), subject=eventWords(scope.topic || '');
  return anchors.some(passage=>{
    const shared=[...eventWords(passage)].filter(word=>details.has(word) && !subject.has(word));
    return shared.length>=2;
  });
}
