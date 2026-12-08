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

export function supportsReportedDates(claim, articles) {
  const claimed = calendarDays(claim.statement);
  if (!claimed.length) return true;
  // Keep each publisher's dates together. Another story in the answer can be
  // published on a different day from the one that made the announcement.
  const quotes = new Map();
  for (const ref of claim.support) {
    const page = articles[ref.sourceId - 1];
    if (page) quotes.set(page,[...(quotes.get(page) || []),ref.quote]);
  }
  if (!quotes.size) return false;
  for (const [page,passages] of quotes) {
    const quoted = passages.join(' ');
    const available = calendarDays(quoted);
    if (/^\d{4}-\d\d-\d\d$/u.test(page.publishedAt) && /\b(?:today|hoy|bugün|aujourd['’]hui)\b/iu.test(quoted)) {
      available.push(...calendarDays(page.publishedAt));
    }
    if (!claimed.every(date=>available.some(other=>other.month===date.month && other.day===date.day &&
      (!date.year || !other.year || date.year===other.year)))) return false;
  }
  return true;
}
