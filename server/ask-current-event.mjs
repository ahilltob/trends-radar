// A publisher-only inference needs a reported event near the snapshot and
// enough detail to identify the same event in both the answer and the quote.
// A passage that fails this check may still support ordinary background.
const hour = 3_600_000;
const normalize = text => String(text || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
const terms = text => normalize(text).match(/[\p{L}\p{N}]+/gu) || [];
const filler = new Set(('the and are was were for its our has had his her him who both about after amid around because before being could did does during event following from '+
  'have having into likely makes many more most news people possibly reason reported reports says since some '+
  'that their them then there these they this those topic trend trending trends users what when where which '+
  'while will with would yesterday today tonight time just current currently latest week month year interest '+
  'attention view discussion may might monday tuesday wednesday thursday friday saturday sunday january '+
  'february march april june july august september october november december').split(' '));
function details(text, ignore) {
  return new Set(terms(text).filter(word=>word.length>=3 && !ignore.has(word) && !filler.has(word) &&
    !/^\d+$/u.test(word)).map(word=>word.replace(/(?:ing|ed|s)$/u,'')));
}

const historical = /\b(?:last (?:month|season|year|decade)|(?:weeks?|months?|years?) ago|anniversary of|look(?:ing)? back (?:at|on)|from the archives)\b/iu;
const upcoming = /\b(?:upcoming|scheduled|set (?:to|for)|will|tomorrow|later (?:today|tonight)|next (?:week|month|year)|expected to|plan(?:s|ned)? to|ahead of (?:the )?(?:start|opening|kickoff|visit|hearing|meeting))\b/iu;
const announcement = /\b(?:announc(?:e[ds]?|ing)|unveil(?:ed|s)?|confirm(?:ed|s)?|schedul(?:ed|ing))\b/iu;
const finished = /\b(?:won|defeated|beat|ended|finished|concluded|completed|overturned|final score|final result)\b/iu;
// Finishing a phase does not finish the event containing it. Keep other
// clauses: a report can describe the first reading AND the final vote.
const phase = '(?:(?:(?:first|second|third|opening|initial|preliminary) (?:\\p{L}+ )?(?:reading|vote|round|session|stage|phase|period|quarter|half))|half|quarter)';
const phaseEnd = new RegExp('\\b(?:ended|finished|completed|concluded|won) (?:the |its |their |an? )?'+phase+
  '\\b|\\b'+phase+' (?:has |had |was |is )?(?:ended|finished|completed|concluded)\\b','giu');
const isFinal = text=>finished.test(text.replace(phaseEnd,' '));
const ongoing = /\b(?:underway|ongoing|in progress|in session|at halftime|is live|are live)|\b(?:is|are|was|were)\s+(?:now |currently )?(?!trending\b|drawing\b|attracting\b|gaining\b)(?:[\p{L}]+ing)\b/iu;
const eventAction = /\b(?:began|begins?|started|kicked off|broke out|went on strike|issued|launched|released|opened|closed|shut|passed|approved|signed|resigned|voted|elected|halted|stopped|reopened|introduced|ruled|published|cancelled|canceled|suspended|appeared|sent|met|took effect|took place)\b/iu;
const monthPattern = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(20\d\d)\b)?/giu;
const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
export function hasDistantDate(text, localDay, onlyFuture = false) {
  // Resolve month/day-only mentions around New Year against the closest year.
  const day = Date.parse(localDay), year = new Date(day).getUTCFullYear();
  const dates = [...text.matchAll(/\b(20\d\d-\d\d-\d\d)\b/gu)].map(match=>Date.parse(match[1]));
  for (const [,name,date,explicitYear] of text.matchAll(monthPattern)) {
    const month = months.indexOf(name.toLowerCase().slice(0,3));
    const years = explicitYear ? [Number(explicitYear)] : [year-1,year,year+1];
    const candidates = years.map(y=>Date.UTC(y,month,Number(date)));
    dates.push(candidates.sort((a,b)=>Math.abs(a-day)-Math.abs(b-day))[0]);
  }
  return dates.some(time=>time>day || (!onlyFuture && time<day-24*hour));
}

// "Are playing at 10 p.m." is a preview until kickoff. A map city's zone
// describes the audience; use a zone given in the passage for event clocks.
const clockZones = {et:'America/New_York',ct:'America/Chicago',mt:'America/Denver',pt:'America/Los_Angeles',
  est:'Etc/GMT+5',edt:'Etc/GMT+4',cst:'Etc/GMT+6',cdt:'Etc/GMT+5',mst:'Etc/GMT+7',mdt:'Etc/GMT+6',
  pst:'Etc/GMT+8',pdt:'Etc/GMT+7',utc:'UTC',gmt:'UTC'};
export function futureClock(passage, observed, unknownIsFuture = true) {
  for (const [,h,m,period,zone] of passage.matchAll(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?\s*(est|edt|cst|cdt|mst|mdt|pst|pdt|et|ct|mt|pt|utc|gmt)?\b/giu)) {
    if (!zone) {
      if (unknownIsFuture) return true;
      continue;
    }
    const localTime = new Intl.DateTimeFormat('en-GB',{timeZone:clockZones[zone.toLowerCase()],hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(observed);
    const [hours,minutes] = localTime.split(':').map(Number);
    const eventHours = Number(h)%12 + (period.toLowerCase()==='p'?12:0);
    if (eventHours*60+Number(m || 0)>hours*60+minutes) return true;
  }
  return false;
}

const started = /\b(?:has (?:already )?(?:begun|started)|began|started|kicked off|took effect)\b/iu;
const occurred = /\b(?:played|faced|met|visited|attended|hosted|performed|gathered|convened|held|occurred|happened|took place)\b/iu;
export const previewTitle = /\b(?:how to (?:watch|attend|join|register|listen|follow)|what to (?:watch|expect|know)|preview|(?:event|visitor|viewing) guide|itinerary)\b/iu;
const forecast = /\b(?:predict\w*|projected|forecast|would|could|odds|if|expects? to)\b/iu;
function liveMilestone(passage, page) {
  if (previewTitle.test(page.title || '') || upcoming.test(passage) || forecast.test(passage) ||
      historical.test(passage) || isFinal(passage)) return false;
  // A reported intermediate measurement is different from a final result or
  // a prediction. Other procedural steps need the context of live coverage.
  if (/\b(?:leads?|trails?|ahead)\b[^.!?]{0,55}\b\d{1,3}\s*[-–:]\s*\d{1,3}\b/iu.test(passage) ||
      /\b(?:at|into) halftime\b|\b(?:at the end of|entering|through|during) the (?:first|second|third|opening) (?:quarter|period|round|stage)\b/iu.test(passage)) return true;
  return /\b(?:live|underway|in progress|in session)\b/iu.test((page.title || '')+' '+passage) &&
    /\b(?:has|have|just)\s+(?:just\s+)?\p{L}+(?:ed|ted|en)\b/iu.test(passage) &&
    /\b(?:first|second|initial|opening|next)\s+(?:\p{L}+\s+)?\p{L}+/iu.test(passage);
}
const statusSentences = new Intl.Segmenter('en',{granularity:'sentence'});
const compact = text=>String(text).normalize('NFKC').replace(/\s+/gu,' ').trim();
function statusPassage(page, quote) {
  const body = compact(page.excerpt), passage = compact(quote);
  // Sentence boundaries depend on case; lowercasing a live dispatch before
  // segmentation can merge distant outcomes into the cited observation.
  const start = body.toLowerCase().indexOf(passage.toLowerCase());
  if (start<0) return passage;
  const pieces = [...statusSentences.segment(body)];
  const end = start+passage.length;
  const nearby = pieces.filter(part=>part.index<end && part.index+part.segment.length>start);
  const next = pieces.find(part=>part.index>=end);
  // Some previews give the event time in the immediately following sentence.
  if (next && /^(?:it|this (?:event|meeting|game)|the (?:event|meeting|matchup|hearing|game|start)|kickoff|opening)\b.{0,40}(?:scheduled|begins? at|starts? at|set for)/iu.test(next.segment)) nearby.push(next);
  return nearby.map(part=>part.segment.trim()).join(' ');
}

function linkedContext(page,quotes) {
  const pieces=[...statusSentences.segment(compact(page.excerpt))].map(item=>item.segment.trim());
  const cited=new Set();
  for (const quote of quotes) {
    const passage=normalize(compact(quote));
    const i=pieces.findIndex(s=>normalize(s).includes(passage));
    if (i>=0) cited.add(i);
  }
  const neighbors=[];
  for (const i of cited) {
    if (i>0 && (cited.has(i-2) || /^(?:they|he|she|it|that|this|their|its|his|her)\b/iu.test(pieces[i]))) neighbors.push(pieces[i-1]);
  }
  return [...quotes,...neighbors].join(' ');
}

// A preview cannot establish live action or a result even if the quote
// starts halfway through the preview and an X News lead repeats the claim.
export function contradictsEventStatus(claim, articles, scope) {
  const statement = claim?.statement || '';
  const live = ongoing.test(statement);
  const result = isFinal(statement);
  if ((!live && !result && !started.test(statement) && !occurred.test(statement)) || upcoming.test(statement)) return false;
  const observed = Date.parse(scope.observedAt);
  if (!Number.isFinite(observed)) return false;
  // A story overseas can already have tomorrow's date in the audience's city.
  // An unzoned calendar date is definitely future only past UTC+14's day.
  const latestDay = new Date(observed+14*hour).toISOString().slice(0,10);
  if (hasDistantDate(statement,latestDay,true) && !/\b(?:currently|right now|already)\b/iu.test(statement)) return false;
  let contrary = false;
  for (const {sourceId,quote} of claim.support || []) {
    const page = articles[sourceId-1];
    if (!page || !quote) continue;
    const passage = statusPassage(page,quote);
    const age = observed-Date.parse(page.publishedAt);
    const stale = live && age>(/^\d{4}-\d{2}-\d{2}$/u.test(page.publishedAt) ? 48 : 4)*hour;
    const inProgress = ongoing.test(passage) || liveMilestone(passage,page);
    const final = isFinal(passage);
    const happened = started.test(passage) || occurred.test(passage);
    const preview = upcoming.test(passage) || forecast.test(passage) || futureClock(passage,observed,false) || hasDistantDate(passage,latestDay,true) ||
      (previewTitle.test(page.title || '') && !final && !happened);
    if (preview || stale || (live && final) || (result && inProgress && !final)) {
      contrary = true;
    } else if ((result ? final : live ? inProgress : happened || inProgress || final) && age>=0 && Number.isFinite(age)) {
      return false;
    }
  }
  return contrary;
}

export function supportsCurrentEvent(claim, articles, scope) {
  const observed = Date.parse(scope.observedAt);
  if (!Number.isFinite(observed) || !scope.topic || !claim?.statement || !Array.isArray(claim.support)) return false;
  const localDay = new Intl.DateTimeFormat('en-CA',{timeZone:scope.timeZone || 'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).format(observed);
  const subject = terms(scope.topic).join(' ');
  if (!subject) return false;
  const relevant = text=>(' '+terms(text).join(' ')+' ').includes(' '+subject+' ');
  const excluded = new Set(terms(scope.topic));
  const statement = claim.statement;
  const claimDetails = details(statement,excluded);
  if (claimDetails.size<2) return false;

  const passages = new Map();
  for (const {sourceId,quote} of claim.support) {
    const page = articles[sourceId-1];
    if (!page || !quote || !normalize(page.excerpt).includes(normalize(quote))) return false;
    passages.set(page,[...(passages.get(page) || []),quote]);
  }
  const measures = (statement.match(/(?<![\d-])\b\d{1,3}[-–]\d{1,3}\b(?![\d-])/gu) || [])
    .map(value=>value.replace(/–/gu,'-'));
  const measured = quotes=>measures.every(value=>quotes.some(quote=>quote.replace(/–/gu,'-').includes(value)));
  if (!measured([...passages.values()].flat())) return false;
  for (const [page,quotes] of passages) {
    const quote = quotes.join(' ');
    const context = linkedContext(page,quotes);
    if (!relevant(context) || historical.test(quote)) continue;
    const published = Date.parse(page.publishedAt);
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/u.test(page.publishedAt);
    const age = dateOnly ? Date.parse(localDay)-published : observed-published;
    if (!Number.isFinite(age) || age<0 || age>36*hour) continue;
    const isAnnouncement = announcement.test(quote) && announcement.test(statement);
    const isOngoing = ongoing.test(statement);
    const milestone = quotes.some(ref=>liveMilestone(statusPassage(page,ref),page));
    if (isOngoing && (!(ongoing.test(quote) || milestone) || forecast.test(quote) || upcoming.test(quote) || isFinal(quote) ||
      dateOnly || age>4*hour || futureClock(quote,observed))) continue;
    if (isFinal(statement) && !isFinal(quote)) continue;
    if ((upcoming.test(quote) && !upcoming.test(statement) && !isAnnouncement) ||
        (!isAnnouncement && hasDistantDate(quote,localDay))) continue;
    if (!(ongoing.test(quote) || milestone || eventAction.test(quote) || occurred.test(quote) || announcement.test(quote) || isFinal(quote))) continue;
    const inQuote = details(context,excluded);
    if (milestone && isOngoing) {
      // A schedule can supply names or the venue missing from a short live
      // update. Require another identifying detail shared by both passages.
      for (const [other,refs] of passages) {
        if (other===page || !relevant(refs.join(' ')) || !(Date.parse(other.publishedAt)<=observed)) continue;
        const otherWords = details(refs.join(' '),excluded);
        if ([...inQuote].some(word=>otherWords.has(word) && claimDetails.has(word) &&
            !/^(?:game|match|first|score|live|council|member|worker|team|week|round|stage|service)$/u.test(word))) {
          for (const word of otherWords) inQuote.add(word);
        }
      }
    }
    const shared = [...claimDetails].filter(word=>inQuote.has(word));
    if (milestone && isOngoing && shared.length>=3 && measures.length && measured(quotes)) return true;
    if (shared.length>=2 && shared.length*2>=claimDetails.size) return true;
  }
  return false;
}
