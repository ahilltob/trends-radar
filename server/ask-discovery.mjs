// These signals choose what to read next. Only passages fetched from a publisher
// can support the subsequent explanation.
const day = 86_400_000;
const fold = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu,'')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

function subjectVariants(topic, articles = []) {
  const bare = String(topic || '').replace(/^[#@]/,'').trim().slice(0,160);
  if (!bare) return [];
  const expanded = bare.replace(/(\p{Ll}|\d)(\p{Lu})/gu,'$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu,'$1 $2').replace(/[_-]+/g,' ').trim();
  const variants = [bare, expanded];
  if (/^#/.test(topic)) {
    // Compact campaign tags often contain an independently searchable named
    // initiative such as an acronym with a year. Keep its digits intact.
    const identifiers = expanded.split(/\s+/).filter(word =>
      /^(?=.{3,})(?:\p{Lu}{2,}\d*|\p{L}{2,}\d{2,})$/u.test(word));
    variants.push(...identifiers);
    // Publishers frequently spell the initiative's short name separately,
    // even when the displayed or typed hashtag is entirely lowercase.
    for (const page of articles) {
      const candidates = String(page.title || '').match(/[\p{L}]{2,}\d{2,}/gu) || [];
      for (const name of candidates) {
        if (name.length < bare.length && fold(bare).includes(fold(name)) &&
            !variants.some(variant=>fold(variant) === fold(name))) variants.push(name);
      }
    }
  }
  return [...new Set(variants)];
}

function mentions(value, variants) {
  const haystack = ' ' + fold(value) + ' ';
  return variants.some(variant => haystack.includes(' ' + fold(variant) + ' '));
}

function siteOf(href) {
  try {
    const host = new URL(href).hostname;
    const parts = host.split('.');
    if (parts.length > 2 && /^(?:www|mail|m)$/i.test(parts[0])) return parts.slice(1).join('.');
    return host;
  } catch { return ''; }
}

function articleKey(href) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return siteOf(href) + url.pathname.replace(/\/$/,'') + url.search;
  } catch { return ''; }
}

function standingPage(href) {
  try {
    const path = new URL(href).pathname.replace(/\/$/,'');
    return !path || /\/(?:about(?:-us)?|support(?:-us)?|contact(?:-us)?|donate|news|tags?|archive|search|trends|trending)$/i.test(path);
  } catch { return false; }
}

const monthNames = ['en','fr','es','tr'].flatMap(locale => ['long','short'].map(month =>
  new Intl.DateTimeFormat(locale,{month,timeZone:'UTC'})));

function hasNearbyDate(prose, observedAt) {
  const words = ' ' + fold(prose) + ' ';
  for (let offset = -7; offset <= 1; offset++) {
    const date = new Date(observedAt + offset * day);
    if (prose.includes(date.toISOString().slice(0,10))) return true;
    const dateNumber = date.getUTCDate();
    for (const formatter of monthNames) {
      const month = fold(formatter.format(date));
      if (words.includes(' ' + month + ' ' + dateNumber + ' ') ||
          words.includes(' ' + dateNumber + ' ' + month + ' ')) return true;
    }
  }
  return false;
}

function recentArticle(page, seen, variants, hashtag) {
  const age = Date.parse(seen) - Date.parse(page.publishedAt);
  if (!Number.isFinite(age) || age < -day || age > 7 * day || standingPage(page.url)) return false;
  // Fresh navigation, tag rankings and unrelated sidebars can appear alongside
  // a historical campaign release. The actual subject must appear in the story.
  // A newly published post can simply describe what a hashtag means. If it
  // gives no date within its prose, keep looking for a specific event. Missing
  // this signal only schedules another search; it never discards the source.
  const prose = String(page.excerpt || '').replace(/^Byline:[^.]*\.\s*/i,'');
  if (hashtag && !hasNearbyDate(prose,Date.parse(seen))) return false;
  return mentions(prose, variants) ||
    (mentions(page.title, variants) && String(page.excerpt || '').trim().length >= 40);
}

export function planTrendDiscovery(scope, articles, seen) {
  const variants = subjectVariants(scope.topic,articles);
  const localMonth = /^(\p{L}+)\s+\d{1,2},\s+(\d{4})$/u.exec(scope.localDate || '');
  const month = localMonth ? localMonth[1] + ' ' + localMonth[2] : '';
  const related = articles.filter(page => mentions(page.title + ' ' + page.excerpt, variants));
  const backgroundAlreadyRead = [...related, ...articles.filter(page => !related.includes(page))].slice(0,4)
    .map(page=>({site:siteOf(page.url),title:page.title,publishedAt:page.publishedAt,passage:page.excerpt.slice(0,650)}));
  const subject = variants.at(-1);
  const sites = [...new Set(related.map(page=>siteOf(page.url)).filter(Boolean))].slice(0,2);
  const audience = typeof scope.audience === 'string' ? scope.audience : '';
  const suggestedQueries = subject ? [
    [subject, audience, month].filter(Boolean).join(' '),
    ...sites.map(site => ['site:'+site,subject,month].filter(Boolean).join(' '))
  ] : [];
  return {needsUpdate:!articles.some(page=>recentArticle(page,seen,variants,/^#/.test(scope.topic))),
    month,subjectVariants:variants,suggestedQueries,backgroundAlreadyRead};
}

export function rankDiscoveryLeads(leads, {topic, month = '', knownArticles = []}) {
  const keys = new Set(knownArticles.map(page=>articleKey(page.url)).filter(Boolean));
  const titles = new Set(knownArticles.map(page=>fold(page.title)).filter(title=>title.length >= 18));
  const sites = new Set(knownArticles.map(page=>siteOf(page.url)));
  const variants = subjectVariants(topic,knownArticles);
  const monthName = fold(month).split(' ')[0];
  const candidates = [];
  for (const lead of leads) {
    const key = articleKey(lead.url), title = fold(lead.title);
    if (!key || keys.has(key) || (title.length >= 18 && titles.has(title))) continue;
    keys.add(key);
    if (title.length >= 18) titles.add(title);
    const name = (lead.title || '') + ' ' + new URL(lead.url).pathname;
    let score = mentions(name,variants) ? 3 : 0;
    if (knownArticles.length) {
      if (sites.has(siteOf(lead.url))) score++;
      if (standingPage(lead.url)) score -= 5;
      if (monthName && (' ' + fold(name) + ' ').includes(' ' + monthName + ' ')) score += 2;
    }
    candidates.push({lead,score});
  }
  return candidates.sort((a,b)=>b.score-a.score).map(item=>item.lead);
}
