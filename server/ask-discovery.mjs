import { futureClock, hasDistantDate, previewTitle } from './ask-current-event.mjs';

// These signals choose what to read next. Only passages fetched from a publisher
// can support the subsequent explanation.
const day = 86_400_000;
const sentences = new Intl.Segmenter(undefined,{granularity:'sentence'});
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

// Search again when a new page supplies only a dangling update. This is a
// discovery hint, so an unrecognized phrasing never excludes a usable source.
function hasEventPassage(prose, variants, topicalTitle) {
  const bodyNamesTopic = mentions(prose,variants);
  for (const {segment} of sentences.segment(prose)) {
    const line = segment.trim().replace(/^["“'‘(]+/u,'');
    if (!line || /^(?:\.{2,}|…|[,;:])|(?:\.{2,}|…)$/u.test(line) ||
        /^(?:and|but|which|that|he|she|they|it|these|those|including|such as|all (?:on|in|at))\b/iu.test(line)) continue;
    if (/^\p{Ll}/u.test(line) && !/^\p{Ll}+\p{Lu}/u.test(line)) continue;
    if (bodyNamesTopic ? mentions(line,variants) : topicalTitle) return true;
  }
  return false;
}

function recentArticle(page, seen, variants, hashtag, checkEvent) {
  const age = Date.parse(seen) - Date.parse(page.publishedAt);
  if (!Number.isFinite(age) || age < -day || age > 7 * day || standingPage(page.url)) return false;
  // Fresh navigation, tag rankings and unrelated sidebars can appear alongside
  // a historical campaign release. The actual subject must appear in the story.
  // A newly published post can simply describe what a hashtag means. If it
  // gives no date within its prose, keep looking for a specific event. Missing
  // this signal only schedules another search; it never discards the source.
  const prose = String(page.excerpt || '').replace(/^Byline:[^.]*\.\s*/i,'');
  if (hashtag && !hasNearbyDate(prose,Date.parse(seen))) return false;
  if (checkEvent && !hasEventPassage(prose,variants,mentions(page.title,variants))) return false;
  return mentions(prose, variants) ||
    (mentions(page.title, variants) && String(page.excerpt || '').trim().length >= 40);
}

const timetable = /\b(?:where (?:to|can .*?) (?:watch|stream|listen)|how (?:and where )?to (?:stream|tune in)|start time|kickoff time|schedule|live stream|what time (?:does|is|are)|ways to watch)\b/iu;
const prospective = /\b(?:scheduled (?:to|for)|expected to|(?:is|are) (?:set|slated|due) to|will (?:begin|start|play|face|meet|convene|perform|vote|speak|hold|host|open|appear)|(?:starts?|begins?|kicks? off) at)\b/iu;
const announced = /\b(?:announc(?:ed|es)|unveil(?:ed|s)|confirm(?:ed|s)|postpon(?:ed|es)|cancell?(?:ed|s))\b/iu;
const dispatch = /\b(?:is|are) (?:currently |now )?(?:underway|in progress|in session)|\b(?:has|have) (?:just |already )?(?:begun|started|opened|voted|passed|reached|concluded)|\b(?:began|kicked off|walked out|took effect|voted|passed|approved|was postponed)\b/iu;
function isPreview(page) {
  const guide = previewTitle.test(page.title) || timetable.test(page.title);
  if (!guide && !prospective.test(page.excerpt)) return false;
  // A newly announced decision can itself be the news, even if the event
  // it concerns is still in the future.
  if (announced.test(page.title) || (!guide && announced.test(page.excerpt))) return false;
  return ![...sentences.segment(page.excerpt)].some(({segment})=>dispatch.test(segment) &&
    !/\b(?:last (?:week|month|year|season)|previously|days ago|years ago)\b/iu.test(segment));
}

function dueForUpdate(page, seen) {
  const at = Date.parse(seen);
  const text = page.title+' '+page.excerpt;
  // In discovery an ambiguous time merits another search. Only defer it
  // when the guide clearly puts the event in the future.
  const latestDay = new Date(at+14*3_600_000).toISOString().slice(0,10);
  if (/\bnext (?:week|month|year)\b/iu.test(text) || hasDistantDate(text,latestDay,true)) return false;
  if (at-Date.parse(page.publishedAt)<day) {
    if (/\btomorrow\b/iu.test(text) && at-Date.parse(page.publishedAt)<12*3_600_000) return false;
    if (futureClock(text,at,false) && futureClock(text,at+30*60_000,false)) return false;
  }
  return true;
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
  const checkEvent = scope.platform==='X';
  const recent = articles.filter(page=>recentArticle(page,seen,variants,/^#/.test(scope.topic),checkEvent));
  const previewOnly = checkEvent && recent.length>0 && recent.every(isPreview) && recent.some(page=>dueForUpdate(page,seen));
  return {needsUpdate:!recent.length || previewOnly,previewOnly,
    month,subjectVariants:variants,suggestedQueries,backgroundAlreadyRead};
}

// A dated URL is a cue for choosing which page to open, never proof of when
// an article was published. Allow the neighboring day for local time zones.
function urlEdition(path) {
  const date = /(?:^|[\/_-])((?:19|20)\d{2})[\/_-](\d{2})[\/_-](\d{2})(?=[\/_.-]|$)/u.exec(path);
  return date ? date.slice(1).join('-') : /\/((?:19|20)\d{2})\//u.exec(path)?.[1] || '';
}

function dateScore(edition, cutoff) {
  if (!edition) return 0;
  if (edition.length === 4) return Number(edition) < new Date(cutoff-31*day).getUTCFullYear() ? -4 : 0;
  const age = (cutoff-Date.parse(edition))/day;
  if (age < -1 || age > 31) return -5;
  return age >= -1 && age < 8 ? 2 : 0;
}

export function rankDiscoveryLeads(leads, {topic, month = '', observedAt, knownArticles = [], preferUpdates = false}) {
  const keys = new Set(knownArticles.map(page=>articleKey(page.url)).filter(Boolean));
  const titles = new Set();
  const sites = new Set(knownArticles.map(page=>siteOf(page.url)));
  const variants = subjectVariants(topic,knownArticles);
  const monthName = fold(month).split(' ')[0];
  const candidates = [];
  const cutoff = Date.parse(observedAt);
  for (const lead of leads) {
    const key = articleKey(lead.url), title = fold(lead.title);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    const path = new URL(lead.url).pathname;
    const edition = Number.isFinite(cutoff) ? urlEdition(path) : '';
    if (title.length >= 18 && knownArticles.some(page=>{
      if (fold(page.title)!==title) return false;
      const knownEdition = edition && articleKey(page.url) && urlEdition(new URL(page.url).pathname);
      // Roundups often reuse a headline for a new daily edition.
      return !knownEdition || knownEdition.startsWith(edition) || edition.startsWith(knownEdition);
    })) continue;
    const name = (lead.title || '') + ' ' + path;
    let score = mentions(name,variants) ? 3 : 0;
    if (preferUpdates) {
      const label = fold(name);
      if (previewTitle.test(label) || timetable.test(label)) score -= 5;
      else if (dispatch.test(label) || /\b(?:live (?:updates?|coverage|blog|results?|scores?|tracker)|liveblog|as it happen(?:s|ed)|situation report|official (?:results?|bulletin)|gamecast|play by play|minute by minute)\b/iu.test(label)) score += 4;
    }
    if (edition) score += dateScore(edition,cutoff);
    if ((knownArticles.length || Number.isFinite(cutoff)) && standingPage(lead.url)) score -= 5;
    if (knownArticles.length) {
      if (sites.has(siteOf(lead.url))) score++;
      if (monthName && (' ' + fold(name) + ' ').includes(' ' + monthName + ' ')) score += 2;
    }
    candidates.push({lead,score,title});
  }
  return candidates.sort((a,b)=>b.score-a.score).filter(({title})=>{
    if (title.length < 18) return true;
    if (titles.has(title)) return false;
    titles.add(title);
    return true;
  }).map(item=>item.lead);
}
