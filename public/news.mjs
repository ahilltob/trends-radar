import { indexHeadlineTopics } from './headline-match.mjs';
import { SAMPLE_NEWS } from './sample-news.mjs';
import { icon } from './icons.mjs';

const $ = id => document.getElementById(id);
const zone = 'America/Toronto';
const dayFormat = new Intl.DateTimeFormat('en-CA', {timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit'});
const dateFormat = new Intl.DateTimeFormat('en-US', {timeZone:zone, month:'short', day:'numeric'});
const hourFormat = new Intl.DateTimeFormat('en-US', {timeZone:zone, hour:'numeric', minute:'2-digit'});
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dayOf = time => dayFormat.format(new Date(time));
const stamp = time => dateFormat.format(new Date(time)) + ' · ' + hourFormat.format(new Date(time)) + ' ET';
const empty = message => '<p class="news-empty">' + escape(message) + '</p>';
const sources = [['google', 'Google'], ['x', 'X']];
const countries = [['CA','Canadian outlets'], ['US','American outlets']];
const headlinesPerPage = 4;
const publicationDay = new Intl.DateTimeFormat('en-US', { timeZone:zone, dateStyle:'medium' });
const noTimes = [];
const comparisonWindow = 24 * 60 * 60_000;
const abcLifetime = 7 * 24 * 60 * 60_000;
const preciseHour = new Intl.DateTimeFormat('en-US', {
  timeZone:zone, hour:'numeric', minute:'2-digit', second:'2-digit'
});
const milliHour = new Intl.DateTimeFormat('en-US', {
  timeZone:zone, hour:'numeric', minute:'2-digit', second:'2-digit', fractionalSecondDigits:3
});
const clockAt = at => (at % 1000 ? milliHour : at % 60_000 ? preciseHour : hourFormat).format(at);
const exactStamp = at => dateFormat.format(at)+' · '+clockAt(at)+' ET';

export function headlineExpiry(h) {
  if (h.outletId !== 'abc-news') return Infinity;
  const firstSeen = Date.parse(h.firstSeenAt);
  return Math.min(firstSeen, h.publishedAt ? Date.parse(h.publishedAt) : firstSeen) + abcLifetime;
}

export function currentNewsReport(report, now) {
  let expiresAt = Infinity;
  function retain(h) {
    const until = headlineExpiry(h);
    if (!(until > now)) return false;
    expiresAt = Math.min(expiresAt, until);
    return true;
  }
  const headlines = report.headlines.filter(retain);
  let status = report.status;
  const abc = status?.find(s => s.outletId === 'abc-news');
  if (abc?.latestHeadline && !retain(abc.latestHeadline)) {
    status = status.map(s => s === abc ? {...s, latestPublishedAt:null, latestHeadline:null} : s);
  }
  const changed = headlines.length !== report.headlines.length || status !== report.status;
  return { report: changed ? {...report, headlines, status} : report, expiresAt };
}

function linkTo(url, label, cls = '') {
  if (!url) return '';
  try {
    const link = new URL(url);
    return ['https:','http:'].includes(link.protocol) && !link.username && !link.password
      ? '<a class="'+escape(cls)+'" href="'+escape(link.href)+'" target="_blank" rel="noopener noreferrer">'+escape(label)+'</a>' : '';
  } catch { return ''; }
}

function titleHtml(row) {
  return linkTo(row.url,row.title,'news-title-link') || escape(row.title);
}
function outletHtml(row) {
  return linkTo(row.publisher?.homepage,row.outlet,'news-outlet-link') || escape(row.outlet);
}
function creditHtml(row) {
  const credit=row.publisher?.credit;
  const label=[row.author && 'By '+escape(row.author),credit && (linkTo(row.publisher.licenseUrl,credit,'news-credit-link') || escape(credit))].filter(Boolean).join(' · ');
  return label?'<small class="news-credit">'+label+'</small>':'';
}

function relation(seen, publication) {
  const delta = seen - Date.parse(publication);
  const distance = Math.abs(delta);
  if (distance === 0) return 'At publication';
  const minutes = Math.floor(distance/60_000);
  let duration;
  if (minutes < 1) duration = 'Under 1 min';
  else if (minutes < 60) duration = minutes+' min';
  else if (minutes < 1440) duration = Math.floor(minutes/60)+'h '+(minutes%60)+'m';
  else duration = Math.floor(minutes/1440)+'d '+Math.floor((minutes%1440)/60)+'h';
  return duration + (delta < 0 ? ' before publication' : ' after publication');
}

// Older and local-only reports can still show their original wording comparisons.
// A report carrying reviews uses only accepted, source-specific decisions.
export function headlineComparison(article, index, matchWords) {
  const first = new Map();
  if (Array.isArray(article.matchReviews)) {
    const topics = new Map();
    const anchor = Date.parse(article.publishedAt || article.firstSeenAt);
    for (const review of article.matchReviews) {
      if (review.verdict !== 'match' || !['google', 'x'].includes(review.source)) continue;
      const at = Date.parse(review.seenAt);
      if (!Number.isFinite(at) || !Number.isFinite(anchor) || Math.abs(at-anchor) > comparisonWindow) continue;
      const id = review.topicId;
      topics.set(id, index.topics.get(id) || {id, title:review.topicTitle});
      if (!first.has(id)) first.set(id, {});
      const hits = first.get(id);
      if (!hits[review.source] || at < hits[review.source].at)
        hits[review.source] = {source:review.source, locationId:review.locationId, at, time:review.seenAt};
    }
    return {matches:[...topics.values()], first};
  }
  const matches = matchWords(article.title);
  const published = Date.parse(article.publishedAt);
  for (const topic of matches) {
    const hits = {};
    for (const sighting of Number.isFinite(published) ? index.byTopic.get(topic.id) || [] : []) {
      if (sighting.at < published-comparisonWindow) continue;
      if (sighting.at > published+comparisonWindow) break;
      if (!hits[sighting.source]) hits[sighting.source] = sighting;
      if (hits.google && hits.x) break;
    }
    first.set(topic.id, hits);
  }
  return {matches, first};
}

function reviewEvidence(row, reviews) {
  const groups = new Map();
  for (const review of reviews) {
    const key = JSON.stringify([review.topicTitle, review.verdict, review.reason, review.articleEvidence, review.trendEvidence]);
    if (!groups.has(key)) groups.set(key, {review, sources:new Set()});
    groups.get(key).sources.add(review.source);
  }
  return Array.from(groups.values(), group=>{
    const {review} = group;
    const platform = sources.filter(([key])=>group.sources.has(key)).map(([,name])=>name).join(' + ');
    const articleLabel = row.title.includes(review.articleEvidence) ? 'Headline' : 'Publisher summary';
    const material = [[articleLabel, review.articleEvidence], ['Trend wording', review.trendEvidence]];
    const verdict = {different:'Different subject', unclear:'Unclear'}[review.verdict];
    return (verdict ? '<p class="news-verdict">'+verdict+'</p>' : '')+
    '<div class="news-evidence"><strong>'+escape(platform+' · '+review.topicTitle)+'</strong>'+
    (review.reason ? '<p>'+escape(review.reason)+'</p>' : '')+
    '<dl>'+material.filter(([,value])=>value).map(([name,value])=>
      '<div><dt>'+name+'</dt><dd><q>'+escape(value)+'</q></dd></div>').join('')+'</dl></div>';
  }).join('');
}

function otherReviews(row) {
  const others = row.matchReviews?.filter(r=>r.verdict==='different' || r.verdict==='unclear') || [];
  if (!others.length) return '';
  const total=Number(row.matchReviewCounts?.different)+Number(row.matchReviewCounts?.unclear);
  const shown=total>others.length ? others.length+' of '+total : String(others.length);
  return '<details class="news-other-reviews"><summary>Other reviewed candidates ('+shown+')</summary>'+
    reviewEvidence(row,others)+'</details>';
}

export function mountNews({ readApi, onReplay, onSeek, onOpen, onLoad }) {
  const reports = new Map();
  const analyses = new WeakMap();
  const freshness = 5 * 60_000;
  const sampleDate = dayOf(Math.max(...SAMPLE_NEWS.headlines.map(h=>Date.parse(h.firstSeenAt))));
  let ctx, matcher, indexedReport;
  const sampleStatus = SAMPLE_NEWS.outlets.map(outlet => {
    const latest = SAMPLE_NEWS.headlines.filter(h=>h.outletId===outlet.id && h.publishedAt)
      .sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt))[0];
    return {outletId:outlet.id, latestPublishedAt:latest?.publishedAt, latestHeadline:latest};
  });
  const rowLimits = new Map();
  let pickedDay, pickedOutlet = '', pickedId, pickedTopic, userPickedDay = false;
  let boardKey, boardReport, boardIndex, boardStatus, boardOutletOptions;
  let trackKey, trackReport, trackIndex, trackTimes = noTimes, selectedMarker, markerRows = [];
  let lastTrackTime = -Infinity, markerNodes = [];
  let expiryTimer, scheduledExpiry = Infinity;
  function scheduleExpiry(expiresAt) {
    if (scheduledExpiry === expiresAt) return;
    clearTimeout(expiryTimer);
    scheduledExpiry=expiresAt;
    if (Number.isFinite(expiresAt)) expiryTimer=setTimeout(()=>{
      scheduledExpiry=Infinity; onLoad();
    }, Math.max(1,Math.min(2_147_483_647,expiresAt-Date.now())));
  }

  function access(day) {
    const mode = ctx.data.mode;
    const key = mode + '/' + day;
    let rec = reports.get(key);
    if (!rec) {
      rec = { report:null, busy:false, error:false, checked:0, expiresAt:Infinity };
      reports.set(key,rec);
      if (reports.size > 28) reports.delete(reports.keys().next().value);
    }
    if (mode === 'sample') {
      rec.report ??= { ...SAMPLE_NEWS, status:sampleStatus, date:day, headlines:SAMPLE_NEWS.headlines.filter(h=>dayOf(h.publishedAt || h.firstSeenAt)===day) };
    } else if (!rec.busy && (!rec.report || rec.error || (!ctx.data.archive?.frozen && Date.now()-rec.checked >= freshness))) {
      rec.busy = true;
      rec.checked = Date.now();
      readApi('/api/news?date='+encodeURIComponent(day)).then(data => {
        if (!Array.isArray(data.outlets) || !Array.isArray(data.headlines)) throw Error('Invalid headlines');
        Object.assign(rec,currentNewsReport(data,Date.now())); rec.error=false;
      }).catch(()=>{rec.error=true;}).finally(()=>{
        rec.busy=false;
        if (ctx.data.mode===mode && (ctx.view==='news' && pickedDay===day || ctx.view==='replay' && dayOf(ctx.now)===day)) onLoad();
      });
    }
    if (mode==='live' && rec.report && rec.expiresAt<=Date.now())
      Object.assign(rec,currentNewsReport(rec.report,Date.now()));
    scheduleExpiry(mode==='live' ? Math.min(rec.expiresAt,ctx.view==='replay'?(ctx.pinExpires ?? Infinity):Infinity) : Infinity);
    return rec;
  }

  function analyze(report) {
    const cached = analyses.get(report);
    if (cached?.index === ctx.index) return cached;
    const hasReviews=report.headlines.some(h=>Array.isArray(h.matchReviews));
    if (indexedReport !== ctx.index && !hasReviews) {
      indexedReport=ctx.index; matcher=indexHeadlineTopics(ctx.data.topics);
    }
    const outlets = new Map(report.outlets.map(o=>[o.id,o]));
    const rows = report.headlines.map(saved => {
      const article=hasReviews && !Array.isArray(saved.matchReviews) ? {...saved,matchReviews:[]} : saved;
      const publisher=outlets.get(article.outletId);
      return {...article, ...headlineComparison(article,ctx.index,matcher), publisher, outlet:publisher?.name || article.outletId};
    }).sort((a,b)=>Date.parse(b.publishedAt || b.firstSeenAt)-Date.parse(a.publishedAt || a.firstSeenAt) || a.title.localeCompare(b.title));
    const result={index:ctx.index, rows, outlets};
    analyses.set(report,result);
    return result;
  }

  function sourceHits(row, source) {
    return row.matches.some(t=>row.first.get(t.id)?.[source]);
  }

  function sourceLabels(row) {
    const labels=sources.filter(([s])=>sourceHits(row,s)).map(([,label])=>label);
    if (!Array.isArray(row.matchReviews)) return labels.length ? 'Word overlap · '+labels.join(' + ') : row.publishedAt ? 'No overlap in this window' : 'Undated';
    if (labels.length) return 'Matched · '+labels.join(' + ');
    return row.matchReviews.length ? 'No confirmed match' : 'No review yet';
  }

  function renderDetails(row) {
    if (!row) return empty('Select a headline to compare its timing with saved trends.');
    const topic = row.matches.find(t=>t.id===pickedTopic) ||
      row.matches.find(t=>row.first.get(t.id).google && row.first.get(t.id).x) ||
      row.matches.find(t=>row.first.get(t.id).google || row.first.get(t.id).x) || row.matches[0];
    pickedTopic=topic?.id;
    const metadata='<div class="news-byline">'+outletHtml(row)+'</div>';
    const title='<h3 id="news-selected-title">'+titleHtml(row)+'</h3>'+creditHtml(row);
    const newsTime='<dl class="news-dates"><div><dt>Published</dt><dd>'+(row.publishedAt?stamp(row.publishedAt):'Time unavailable')+'</dd></div>'+
      '<div><dt>First collected</dt><dd>'+stamp(row.firstSeenAt)+'</dd></div></dl>';
    const reviewed=Array.isArray(row.matchReviews);
    if (!topic) {
      const message=reviewed
        ? row.matchReviews.length ? 'None of the reviewed candidates was confirmed.' : 'No topic review has been saved for this headline yet.'
        : 'No saved trend matches the wording of this headline.';
      return metadata+title+newsTime+empty(message)+otherReviews(row);
    }
    const chooser = row.matches.length > 1
      ? '<label class="news-topic-select">Matching topic <select id="news-topic">'+row.matches.map(t=>'<option value="'+escape(t.id)+'"'+(t.id===topic.id?' selected':'')+'>'+escape(t.title)+'</option>').join('')+'</select></label>'
      : '<p class="news-matched-topic">Matching topic <strong>'+escape(topic.title)+'</strong></p>';
    const hits=row.first.get(topic.id);
    const comparison=sources.map(([id,label])=>{
      const hit=hits[id];
      let detail='<span>'+(reviewed?'No confirmed match in this feed':row.publishedAt?'No first sighting in this window':'Publication time unavailable')+'</span>';
      if (hit) {
        const place=ctx.index.locations.get(hit.locationId);
        const kind=place && ({country:'country',state:'state',province:'province',territory:'territory',district:'district',metro:'metro',city:'city'})[place.kind];
        const placeLabel=place ? place.name+(kind?' · '+kind+' feed':'') : hit.locationId;
        detail='<strong>'+stamp(hit.time)+'</strong><span>'+escape(placeLabel)+'</span>'+
          (row.publishedAt?'<span class="news-delta">'+escape(relation(hit.at,row.publishedAt))+'</span>':'');
      }
      return '<div class="news-hit"><span class="news-source">'+icon(id,15)+label+'</span><div>'+detail+'</div></div>';
    }).join('');
    const when=Date.parse(row.publishedAt);
    const actionTime=Number.isFinite(when)?'Opens at publication.':'Opens at the topic’s first saved sighting.';
    const evidence=reviewed ? '<section class="news-evidence-list"><h4>Why this matched</h4>'+
      reviewEvidence(row,row.matchReviews.filter(r=>r.topicId===topic.id && r.verdict==='match'))+'</section>'
      : '<p class="news-window">This comparison uses shared wording only.</p>';
    const anchor=row.publishedAt ? 'publication' : 'the first headline collection';
    const action=ctx.index.topics.has(topic.id)
      ? '<div class="news-action"><button class="news-replay" data-news-replay="'+escape(topic.id)+'">'+icon('loop',15)+'Open replay</button><span>'+actionTime+'</span></div>'
      : empty('The map has not loaded this topic yet.');
    return metadata+title+newsTime+chooser+evidence+'<h4>First saved sighting in the comparison window</h4><p class="news-window">Within 24 hours before or after '+anchor+'</p><div class="news-hits">'+comparison+'</div>'+
      action+otherReviews(row);
  }

  function headlineRow(h, current) {
    const time=h.publishedAt || h.firstSeenAt;
    return '<article class="news-row'+(h===current?' selected':'')+'" data-news-id="'+escape(h.id)+'">'+
      '<time datetime="'+escape(time)+'">'+(h.publishedAt?'':'Collected ')+hourFormat.format(new Date(time))+' ET</time>'+
      '<h5>'+titleHtml(h)+'</h5>'+creditHtml(h)+'<div class="news-row-actions"><span class="news-row-signals">'+escape(sourceLabels(h))+'</span>'+
      '<button type="button" data-headline="'+escape(h.id)+'" aria-pressed="'+(h===current)+'" aria-label="'+
      escape('Compare '+h.title)+'">Compare '+icon('arrow',13)+'</button></div></article>';
  }

  function emptyOutlet(outlet, status, truncated) {
    const latest=Date.parse(status?.latestPublishedAt);
    const day=Number.isFinite(latest)?dayOf(latest):null;
    let preview='', jump='';
    if (day && day!==pickedDay && day<=$('news-date').max) {
      const article=status.latestHeadline;
      const dated=escape(publicationDay.format(latest));
      if (day<pickedDay && article?.outletId===outlet.id && Date.parse(article.publishedAt)===latest) {
        preview='<div class="news-previous-story"><span>Latest saved publication · '+dated+'</span><h5>'+
          titleHtml(article)+'</h5>'+creditHtml({...article,publisher:outlet})+'</div>';
      }
      jump='<button class="text-btn news-latest" data-latest-outlet="'+escape(outlet.id)+'" data-latest-day="'+day+
        '" data-latest-id="'+escape(article?.id || '')+'">View '+dated+' headlines '+icon('arrow',13)+'</button>';
    }
    const message=truncated?'No headlines from this outlet in these results.':'No saved headlines for this day.';
    return '<div class="news-outlet-empty"><p>'+message+'</p>'+preview+jump+'</div>';
  }

  function outletSection(outlet, rows, status, current, truncated) {
    const limit=rowLimits.get(outlet.id) || headlinesPerPage;
    const check=status?.error ? 'Latest check failed' : status?.lastSuccessAt ? 'Checked '+stamp(status.lastSuccessAt) : '';
    let body=rows.slice(0,limit).map(h=>headlineRow(h,current)).join('');
    if (rows.length>limit) body+='<button class="text-btn news-more" data-news-more="'+escape(outlet.id)+'">More from '+escape(outlet.name)+'</button>';
    if (!rows.length) body=emptyOutlet(outlet,status,truncated);
    return '<section class="news-outlet" data-news-outlet-id="'+escape(outlet.id)+'"><div class="news-outlet-head"><h4>'+
      (linkTo(outlet.homepage,outlet.name,'news-outlet-link') || escape(outlet.name))+'</h4>'+
      (check?'<span class="news-check'+(status.error?' failed':'')+'">'+escape(check)+'</span>':'')+'</div>'+body+'</section>';
  }

  function board() {
    const rec=access(pickedDay);
    const report=rec.report;
    const status=[rec.error,rec.busy,report?.truncated].join();
    const pages=Array.from(rowLimits).join('|');
    const key=[pickedDay,pickedOutlet,pickedId,pickedTopic,pages].join('|');
    if (boardReport===report && boardIndex===ctx.index && boardStatus===status && boardKey===key) return;
    boardReport=report; boardIndex=ctx.index; boardStatus=status;
    const archiveMaxDay = ctx.data.mode==='live' ? (ctx.data.archive?.endDay || (ctx.data.archive?.end ? dayOf(ctx.data.archive.end) : null)) : null;
    const archiveMinDay = ctx.data.mode==='live' ? (ctx.data.archive?.startDay || null) : null;
    $('news-date').value=pickedDay;
    $('news-date').max=ctx.data.mode==='sample'?sampleDate:(archiveMaxDay || dayOf(Date.now()));
    if (archiveMinDay) $('news-date').min=archiveMinDay; else $('news-date').removeAttribute('min');
    const labels = report?.outlets || [];
    const options=countries.map(([country,label])=>{
      const outlets=labels.filter(o=>o.country===country);
      return outlets.length?'<optgroup label="'+label+'">'+outlets.map(o=>'<option value="'+escape(o.id)+'">'+escape(o.name)+'</option>').join('')+'</optgroup>':'';
    }).join('');
    if (options!==boardOutletOptions) {
      $('news-outlet').innerHTML='<option value="">All outlets</option>'+options;
      boardOutletOptions=options;
    }
    $('news-outlet').value=pickedOutlet;
    const notices = [];
    if (rec.error) notices.push((report?'Showing saved headlines. ':'')+'Headline feed unavailable. <button class="text-btn" data-news-retry>Retry</button>');
    if (!rec.error && rec.busy && !report) notices.push('Loading headlines…');
    if (report?.truncated) notices.push('Showing the most recent headlines in this window.');
    if (ctx.data.mode==='sample') notices.push('Fictional headlines and outlets · Prewritten example reviews');
    if (pickedOutlet==='abc-news' || report && !pickedOutlet && pickedDay<dayOf(Date.now()-7*86_400_000) && labels.some(o=>o.id==='abc-news'))
      notices.push('ABC headlines are available for seven days.');
    $('news-state').innerHTML=notices.join(' ');
    const a=report && analyze(report);
    const rows=(a?.rows || []).filter(h=>!pickedOutlet || h.outletId===pickedOutlet);
    const shownOutlets=labels.filter(o=>!pickedOutlet || o.id===pickedOutlet);
    const outletRows=new Map(shownOutlets.map(o=>[o.id,rows.filter(h=>h.outletId===o.id)]));
    const orderedOutlets=countries.flatMap(([country])=>shownOutlets.filter(o=>o.country===country));
    const current=rows.find(h=>h.id===pickedId) || orderedOutlets.map(o=>outletRows.get(o.id)[0]).find(Boolean);
    if (report) pickedId=current?.id;
    $('news-count').textContent=rows.length;
    $('news-rows').innerHTML=countries.map(([country,label])=>{
      const outlets=shownOutlets.filter(o=>o.country===country);
      if (!outlets.length) return '';
      const count=outlets.reduce((n,o)=>n+outletRows.get(o.id).length,0);
      return '<section class="news-country" data-news-country="'+country+'" aria-labelledby="news-country-'+country+'">'+
        '<header class="news-country-head"><h3 id="news-country-'+country+'">'+label+'</h3><span>'+count+
        (count===1?' headline':' headlines')+'</span></header><div class="news-country-stories">'+outlets.map(o=>outletSection(o,outletRows.get(o.id),
          report.status?.find(s=>s.outletId===o.id),current,report.truncated)).join('')+'</div></section>';
    }).join('') || empty(rec.busy?'Loading headlines…':rec.error?'Headlines unavailable for this day.':'No saved headlines for this day and outlet.');
    $('news-detail').innerHTML=renderDetails(current);
    $('news-totals').hidden=!report;
    if (a) {
      const body=report.outlets.map(o=>{
        const dated=a.rows.filter(h=>h.outletId===o.id && h.publishedAt);
        const any=dated.filter(h=>sourceHits(h,'google') || sourceHits(h,'x')).length;
        return '<tr><th scope="row">'+(linkTo(o.homepage,o.name,'news-outlet-link') || escape(o.name))+'</th><td>'+dated.length+'</td>'+
          sources.map(([s])=>'<td>'+dated.filter(h=>sourceHits(h,s)).length+'</td>').join('')+'<td>'+any+'</td></tr>';
      }).join('');
      const explanation=a.rows.some(h=>Array.isArray(h.matchReviews))
        ? 'Google and X count dated headlines with a confirmed match in the 24 hours before or after publication. Either counts each headline once. Headlines awaiting review appear only under Dated.'
        : 'Google and X count dated headlines with shared wording and a saved feed sighting within 24 hours before or after publication. Either counts each headline once.';
      $('news-summary').innerHTML='<p>'+explanation+' Timing alone cannot establish whether a headline prompted searches or posts.</p>'+
        '<table><thead><tr><th scope="col">Outlet</th><th scope="col">Dated</th><th scope="col">Google</th><th scope="col">X</th><th scope="col">Either</th></tr></thead><tbody>'+body+'</tbody></table>';
    }
    boardKey=[pickedDay,pickedOutlet,pickedId,pickedTopic,pages].join('|');
  }

  function renderContext() {
    const box=$('news-context');
    const pin=ctx.pinnedHeadline;
    box.hidden=!pin && !markerRows.length;
    if (box.hidden) { box.innerHTML=''; return; }
    const chosen=markerRows.find(h=>h.id===selectedMarker);
    let summary='';
    if (pin) {
      const when=Date.parse(pin.publishedAt);
      const first=ctx.index.byTopic.get(ctx.topicId) || [];
      const jumps=sources.map(([source,name])=>{
        const hit=first.find(row=>row.source===source);
        if (!hit) return '<span>'+name+' · No saved sighting</span>';
        return '<span><button type="button" class="text-btn" data-trend-time="'+hit.at+'">'+name+' · '+escape(exactStamp(hit.at))+'</button>'+
          (Number.isFinite(when)?'<small>'+escape(relation(hit.at,pin.publishedAt))+'</small>':'')+'</span>';
      }).join('');
      summary='<div class="news-marker-note" id="news-pinned-note"><span>'+outletHtml(pin)+'</span><strong>'+titleHtml(pin)+'</strong>'+creditHtml(pin)+
        (Number.isFinite(when)?'<button class="text-btn pin-jump" data-pub-jump="'+when+'"><i class="publication-symbol"></i>Published '+escape(exactStamp(when))+'</button>':'<span>Publication time unavailable</span>')+
        '<div class="news-first-times"><b>First saved sighting</b>'+jumps+'</div>'+
        '<button class="text-btn" data-open-headline="'+escape(pin.id)+'">See comparison</button></div>';
    }
    const picker=markerRows.length>(pin?.publishedAt?1:0)
      ? '<label><i class="publication-symbol"></i>Publications <select id="news-marker-picker" aria-label="Choose a published headline"><option value="">Choose a headline ('+markerRows.length+')</option>'+
        markerRows.map(h=>'<option value="'+escape(h.id)+'"'+(chosen===h?' selected':'')+'>'+escape(exactStamp(Date.parse(h.publishedAt))+' · '+h.outlet)+'</option>').join('')+'</select></label>' : '';
    const extra=chosen && chosen.id!==pin?.id
      ? '<div class="news-marker-note"><span>'+escape(exactStamp(Date.parse(chosen.publishedAt)))+' · '+outletHtml(chosen)+'</span><strong>'+titleHtml(chosen)+'</strong>'+creditHtml(chosen)+'<button class="text-btn" data-open-headline="'+escape(chosen.id)+'">See comparison</button></div>' : '';
    box.innerHTML=summary+picker+extra;
  }

  function track() {
    const day=dayOf(ctx.now);
    const report=access(day).report;
    const pin=ctx.pinnedHeadline;
    const pinTime=Date.parse(pin?.publishedAt);
    const key=[day,ctx.topicId,ctx.start,ctx.end,pin?.id].join('|');
    if (report!==trackReport || trackIndex!==ctx.index || key!==trackKey) {
      trackKey=key; trackReport=report; trackIndex=ctx.index;
      const rows=report?analyze(report).rows:[];
      markerRows=rows.filter(h=>h.publishedAt && (h.first.get(ctx.topicId)?.google || h.first.get(ctx.topicId)?.x) &&
        Date.parse(h.publishedAt)>=ctx.start && Date.parse(h.publishedAt)<=ctx.end).reverse();
      if (Number.isFinite(pinTime)) {
        markerRows=markerRows.filter(h=>h.id!==pin.id);
        markerRows.push(pin);
        markerRows.sort((a,b)=>Date.parse(a.publishedAt)-Date.parse(b.publishedAt));
      }
      const times=[...new Set(markerRows.map(h=>Date.parse(h.publishedAt)))];
      trackTimes=times.length?times:noTimes;
      const trackNode=$('news-track'); trackNode.hidden=!times.length;
      trackNode.classList.toggle('with-pin',Number.isFinite(pinTime));
      trackNode.innerHTML=times.map(at=>{
        const matches=markerRows.filter(h=>Date.parse(h.publishedAt)===at);
        const label=exactStamp(at)+' · '+matches.map(h=>h.outlet).join(' / ');
        const pct=(at-ctx.start)/Math.max(1,ctx.end-ctx.start)*100;
        const pinned=at===pinTime;
        return '<button type="button" style="left:'+pct+'%" data-pub-time="'+at+'"'+(pinned?' data-pinned data-side="'+(pct<50?'right':'left')+'"':'')+' aria-label="'+escape('Published '+label)+'" title="'+escape(label)+'"><i></i>'+
          (pinned?'<span><b>Published</b> <time datetime="'+new Date(at).toISOString()+'">'+escape(exactStamp(at))+'</time></span>':'')+'</button>';
      }).join('');
      markerNodes=[...trackNode.children]; lastTrackTime=-Infinity;
      if (!markerRows.some(h=>h.id===selectedMarker)) selectedMarker=null;
      renderContext();
    }
    for (let i=0; i<trackTimes.length; i++) {
      const at=trackTimes[i];
      if ((at<=ctx.now)!==(at<=lastTrackTime)) markerNodes[i].classList.toggle('past',at<=ctx.now);
    }
    lastTrackTime=ctx.now;
    return trackTimes;
  }

  function chooseMarker(article) {
    if (!article) return;
    selectedMarker=article.id; renderContext();
    onSeek(Date.parse(article.publishedAt));
  }

  $('news-date').onchange=e=>{
    if (!e.target.value || e.target.value>e.target.max || (e.target.min && e.target.value<e.target.min)) {e.target.value=pickedDay; return;}
    userPickedDay=true; pickedDay=e.target.value; pickedId=null; pickedTopic=null; rowLimits.clear(); board();
  };
  $('news-outlet').onchange=e=>{pickedOutlet=e.target.value; pickedId=null; pickedTopic=null; rowLimits.clear(); board();};
  $('news-view').onclick=e=>{
    const latest=e.target.closest('[data-latest-outlet]');
    if (latest) {
      userPickedDay=true; pickedDay=latest.dataset.latestDay; pickedOutlet=latest.dataset.latestOutlet;
      pickedId=latest.dataset.latestId || null; pickedTopic=null; rowLimits.clear(); board();
      $('news-date').focus({preventScroll:true});
      return;
    }
    const row=e.target.closest('[data-news-id]');
    if (row) {
      const link=e.target.closest('a');
      if (link && !link.classList.contains('news-title-link')) return;
      const showComparison=()=>{
        pickedId=row.dataset.newsId; pickedTopic=null; board();
        if (link) return;
        if (matchMedia('(max-width:760px)').matches) {
          $('news-comparison-heading').setAttribute('tabindex','-1');
          $('news-comparison-heading').focus({preventScroll:true});
          $('news-detail').closest('section').scrollIntoView({block:'start'});
        } else $('news-rows').querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
      };
      // Let the publisher link open before replacing its originating row.
      if (link) setTimeout(showComparison,0); else showComparison();
      return;
    }
    const replay=e.target.closest('[data-news-replay]');
    if (replay) {
      const h=analyze(access(pickedDay).report).rows.find(h=>h.id===pickedId);
      if (!h) { board(); return; }
      selectedMarker=h.id; trackKey=null;
      onReplay(replay.dataset.newsReplay,h);
    }
    const more=e.target.closest('[data-news-more]');
    if (more) {
      const outlet=more.dataset.newsMore, before=rowLimits.get(outlet) || headlinesPerPage;
      rowLimits.set(outlet,before+headlinesPerPage); board();
      const group=$('news-rows').querySelector('[data-news-outlet-id="'+CSS.escape(outlet)+'"]');
      group?.querySelectorAll('[data-headline]')[before]?.focus({preventScroll:true});
    }
    if (e.target.closest('[data-news-retry]')) {const rec=access(pickedDay);rec.checked=0;rec.error=false;board();}
  };
  $('news-detail').onchange=e=>{if (e.target.id==='news-topic'){pickedTopic=e.target.value;board();$('news-topic')?.focus();}};
  $('news-track').onclick=e=>{
    const marker=e.target.closest('[data-pub-time]');
    if (marker) chooseMarker(marker.hasAttribute('data-pinned')?ctx.pinnedHeadline:markerRows.find(h=>Date.parse(h.publishedAt)===Number(marker.dataset.pubTime)));
  };
  $('news-context').onchange=e=>{if(e.target.id==='news-marker-picker')chooseMarker(markerRows.find(h=>h.id===e.target.value));};
  $('news-context').onclick=e=>{
    const jump=e.target.closest('[data-trend-time],[data-pub-jump]');
    if(jump){onSeek(Number(jump.dataset.trendTime ?? jump.dataset.pubJump)); return;}
    const open=e.target.closest('[data-open-headline]');
    if (!open) return;
    const h=ctx.pinnedHeadline?.id===open.dataset.openHeadline?ctx.pinnedHeadline:markerRows.find(h=>h.id===open.dataset.openHeadline);
    if (h) { userPickedDay=true; pickedDay=dayOf(h.publishedAt || h.firstSeenAt);pickedId=h.id;pickedTopic=ctx.topicId;pickedOutlet='';rowLimits.clear();onOpen(); }
  };
  function defaultLiveDay(data) {
    return data?.archive?.defaultNewsDay || data?.archive?.endDay ||
      (data?.archive?.end ? dayOf(data.archive.end) : dayOf(Date.now()));
  }
  function update(next) {
    const archiveDay = next.data.mode === 'live' && next.data.archive ? defaultLiveDay(next.data) : null;
    if (ctx?.data.mode!==next.data.mode) {
      userPickedDay=false;
      pickedDay=next.data.mode==='sample'?sampleDate:defaultLiveDay(next.data);
      pickedId=undefined;pickedTopic=undefined;pickedOutlet='';rowLimits.clear();
      boardKey=trackKey=null;selectedMarker=null;
    } else if (!userPickedDay && archiveDay && pickedDay !== archiveDay) {
      pickedDay=archiveDay;
      pickedId=undefined;pickedTopic=undefined;rowLimits.clear();
      boardKey=null;
    }
    ctx=next;
    if (ctx.view==='news') board();
    if (ctx.view==='replay') return track();
    if (ctx.view==='live') scheduleExpiry(Infinity);
    return noTimes;
  }
  return {update};
}
