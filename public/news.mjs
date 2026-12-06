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
const noTimes = [];
const comparisonWindow = 24 * 60 * 60_000;
const abcLifetime = 7 * 24 * 60 * 60_000;

export function currentNewsReport(report, now) {
  let expiresAt = Infinity;
  const headlines = report.headlines.filter(h => {
    if (h.outletId !== 'abc-news') return true;
    const firstSeen = Date.parse(h.firstSeenAt);
    const published = h.publishedAt ? Date.parse(h.publishedAt) : firstSeen;
    const until = Math.min(firstSeen, published) + abcLifetime;
    if (!(until > now)) return false;
    expiresAt = Math.min(expiresAt, until);
    return true;
  });
  return { report: headlines.length === report.headlines.length ? report : {...report, headlines}, expiresAt };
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

export function mountNews({ readApi, onReplay, onSeek, onOpen, onLoad }) {
  const reports = new Map();
  const analyses = new WeakMap();
  const freshness = 5 * 60_000;
  const sampleDate = dayOf(Math.max(...SAMPLE_NEWS.headlines.map(h=>Date.parse(h.firstSeenAt))));
  let ctx, matcher, indexedReport;
  let pickedDay, pickedOutlet = '', pickedId, pickedTopic, rowLimit = 25;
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
      rec.report ??= { ...SAMPLE_NEWS, date:day, headlines:SAMPLE_NEWS.headlines.filter(h=>dayOf(h.publishedAt || h.firstSeenAt)===day) };
    } else if (!rec.busy && Date.now()-rec.checked >= freshness) {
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
    scheduleExpiry(mode==='live' ? rec.expiresAt : Infinity);
    return rec;
  }

  function analyze(report) {
    const cached = analyses.get(report);
    if (cached?.index === ctx.index) return cached;
    if (indexedReport !== ctx.index) {
      indexedReport=ctx.index; matcher=indexHeadlineTopics(ctx.data.topics);
    }
    const outlets = new Map(report.outlets.map(o=>[o.id,o]));
    const rows = report.headlines.map(article => {
      const matches=matcher(article.title);
      const published=Date.parse(article.publishedAt);
      const first = new Map();
      for (const topic of matches) {
        const hits={};
        for (const sighting of Number.isFinite(published)?ctx.index.byTopic.get(topic.id) || []:[]) {
          if (sighting.at < published-comparisonWindow) continue;
          if (sighting.at > published+comparisonWindow) break;
          if (!hits[sighting.source]) hits[sighting.source]=sighting;
          if (hits.google && hits.x) break;
        }
        first.set(topic.id,hits);
      }
      const publisher=outlets.get(article.outletId);
      return {...article, matches, first, publisher, outlet:publisher?.name || article.outletId};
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
    return labels.join(' + ') || (row.publishedAt?'No overlap':'Undated');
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
    if (!topic) return metadata+title+newsTime+empty('No matching topic in the saved Google or X feeds.');
    const chooser = row.matches.length > 1
      ? '<label class="news-topic-select">Matching topic <select id="news-topic">'+row.matches.map(t=>'<option value="'+escape(t.id)+'"'+(t.id===topic.id?' selected':'')+'>'+escape(t.title)+'</option>').join('')+'</select></label>'
      : '<p class="news-matched-topic">Matching topic <strong>'+escape(topic.title)+'</strong></p>';
    const hits=row.first.get(topic.id);
    const comparison=sources.map(([id,label])=>{
      const hit=hits[id];
      let detail='<span>'+(row.publishedAt?'No first sighting in this window':'Publication time unavailable')+'</span>';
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
    const within=Number.isFinite(when) && when>=ctx.start && when<=ctx.end;
    const actionTime=within?'Opens at publication.':'Opens at the topic’s first saved sighting.';
    return metadata+title+newsTime+chooser+'<h4>First seen in saved feeds</h4><p class="news-window">Within 24 hours before or after publication</p><div class="news-hits">'+comparison+'</div>'+
      '<div class="news-action"><button class="news-replay" data-news-replay="'+escape(topic.id)+'">'+icon('loop',15)+'Open replay</button><span>'+actionTime+'</span></div>';
  }

  function board() {
    const rec=access(pickedDay);
    const report=rec.report;
    const status=[rec.error,rec.busy,report?.truncated].join();
    const key=[pickedDay,pickedOutlet,pickedId,pickedTopic,rowLimit].join('|');
    if (boardReport===report && boardIndex===ctx.index && boardStatus===status && boardKey===key) return;
    boardReport=report; boardIndex=ctx.index; boardStatus=status;
    $('news-date').value=pickedDay;
    $('news-date').max=ctx.data.mode==='sample'?sampleDate:dayOf(Date.now());
    const labels = report?.outlets || [];
    const options = labels.map(o=>'<option value="'+escape(o.id)+'">'+escape(o.name)+'</option>').join('');
    if (options!==boardOutletOptions) {
      $('news-outlet').innerHTML='<option value="">All outlets</option>'+options;
      boardOutletOptions=options;
    }
    $('news-outlet').value=pickedOutlet;
    const notices = [];
    if (rec.error) notices.push((report?'Showing saved headlines. ':'')+'Headline feed unavailable. <button class="text-btn" data-news-retry>Retry</button>');
    if (!rec.error && rec.busy && !report) notices.push('Loading headlines…');
    if (report?.truncated) notices.push('Showing the most recent headlines in this window.');
    const failed=(report?.status || []).filter(o=>o.error && (!pickedOutlet || o.outletId===pickedOutlet));
    if (failed.length) notices.push('Latest check failed for '+failed.map(o=>escape(labels.find(x=>x.id===o.outletId)?.name || o.outletId)).join(', ')+'.');
    if (ctx.data.mode==='sample') notices.push('Fictional headlines and outlets');
    if (pickedOutlet==='abc-news' || report && !pickedOutlet && pickedDay<dayOf(Date.now()-7*86_400_000) && labels.some(o=>o.id==='abc-news'))
      notices.push('ABC headlines are available for seven days.');
    $('news-state').innerHTML=notices.join(' ');
    const a=report && analyze(report);
    const rows=(a?.rows || []).filter(h=>!pickedOutlet || h.outletId===pickedOutlet);
    const current=rows.find(h=>h.id===pickedId) || rows[0];
    pickedId=current?.id;
    $('news-count').textContent=rows.length;
    $('news-rows').innerHTML=rows.slice(0,rowLimit).map(h=>{
      const time=h.publishedAt || h.firstSeenAt;
      return '<article class="news-row'+(h===current?' selected':'')+'"><div class="news-row-meta">'+
        outletHtml(h)+'<time datetime="'+escape(time)+'">'+(h.publishedAt?'':'Collected ')+hourFormat.format(new Date(time))+'</time></div>'+
        '<h3>'+titleHtml(h)+'</h3>'+creditHtml(h)+'<div class="news-row-actions"><span class="news-row-signals">'+escape(sourceLabels(h))+'</span>'+
        '<button type="button" data-headline="'+escape(h.id)+'" aria-pressed="'+(h===current)+'">Compare '+icon('arrow',13)+'</button></div></article>';
    }).join('') || empty(rec.busy?'Loading headlines…':rec.error?'Headlines unavailable for this day.':'No saved headlines for this day and outlet.');
    if (rows.length>rowLimit) $('news-rows').insertAdjacentHTML('beforeend','<button class="text-btn news-more" data-news-more>Show more headlines</button>');
    $('news-detail').innerHTML=renderDetails(current);
    $('news-totals').hidden=!report;
    if (a) {
      const body=report.outlets.map(o=>{
        const dated=a.rows.filter(h=>h.outletId===o.id && h.publishedAt);
        const any=dated.filter(h=>sourceHits(h,'google') || sourceHits(h,'x')).length;
        return '<tr><th scope="row">'+(linkTo(o.homepage,o.name,'news-outlet-link') || escape(o.name))+'</th><td>'+dated.length+'</td>'+
          sources.map(([s])=>'<td>'+dated.filter(h=>sourceHits(h,s)).length+'</td>').join('')+'<td>'+any+'</td></tr>';
      }).join('');
      $('news-summary').innerHTML='<p>Of each outlet’s dated headlines, how many mention a topic first seen in a saved feed within 24 hours before or after publication? Counts use the snapshots collected so far. Timing alone cannot establish whether coverage prompted searches or posts.</p>'+
        '<table><thead><tr><th scope="col">Outlet</th><th scope="col">Dated</th><th scope="col">Google</th><th scope="col">X</th><th scope="col">Either</th></tr></thead><tbody>'+body+'</tbody></table>';
    }
    boardKey=[pickedDay,pickedOutlet,pickedId,pickedTopic,rowLimit].join('|');
  }

  function renderContext() {
    const box=$('news-context');
    box.hidden=!markerRows.length;
    if (box.hidden) { box.innerHTML=''; return; }
    const chosen=markerRows.find(h=>h.id===selectedMarker);
    const day=dateFormat.format(new Date(markerRows[0].publishedAt));
    box.innerHTML='<label><i class="publication-symbol"></i>Published '+escape(day)+' <select id="news-marker-picker" aria-label="Choose a published headline"><option value="">Choose a headline ('+markerRows.length+')</option>'+
      markerRows.map(h=>'<option value="'+escape(h.id)+'"'+(chosen===h?' selected':'')+'>'+escape(stamp(h.publishedAt)+' · '+h.outlet)+'</option>').join('')+'</select></label>'+
      (chosen?'<div class="news-marker-note"><span>'+escape(stamp(chosen.publishedAt))+' · '+outletHtml(chosen)+'</span><strong>'+titleHtml(chosen)+'</strong>'+creditHtml(chosen)+'<button class="text-btn" data-open-headline>See comparison</button></div>':'');
  }

  function track() {
    const day=dayOf(ctx.now);
    const report=access(day).report;
    const key=[day,ctx.topicId,ctx.start,ctx.end].join('|');
    if (report!==trackReport || trackIndex!==ctx.index || key!==trackKey) {
      trackKey=key; trackReport=report; trackIndex=ctx.index;
      const rows=report?analyze(report).rows:[];
      markerRows=rows.filter(h=>h.publishedAt && (h.first.get(ctx.topicId)?.google || h.first.get(ctx.topicId)?.x) &&
        Date.parse(h.publishedAt)>=ctx.start && Date.parse(h.publishedAt)<=ctx.end).reverse();
      const times=[...new Set(markerRows.map(h=>Date.parse(h.publishedAt)))];
      trackTimes=times.length?times:noTimes;
      const trackNode=$('news-track'); trackNode.hidden=!times.length;
      trackNode.innerHTML=times.map(at=>{
        const matches=markerRows.filter(h=>Date.parse(h.publishedAt)===at);
        const label=stamp(at)+' · '+matches.map(h=>h.outlet).join(' / ');
        const pct=(at-ctx.start)/Math.max(1,ctx.end-ctx.start)*100;
        return '<button type="button" style="left:'+pct+'%" data-pub-time="'+at+'" aria-label="'+escape('Published '+label)+'" title="'+escape(label)+'"><i></i></button>';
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
    if (!e.target.value || e.target.value>e.target.max) {e.target.value=pickedDay; return;}
    pickedDay=e.target.value; pickedId=null; pickedTopic=null; rowLimit=25; board();
  };
  $('news-outlet').onchange=e=>{pickedOutlet=e.target.value; pickedId=null; pickedTopic=null; rowLimit=25; board();};
  $('news-view').onclick=e=>{
    const head=e.target.closest('[data-headline]');
    if (head) {
      pickedId=head.dataset.headline; pickedTopic=null; board();
      if (matchMedia('(max-width:760px)').matches) {
        $('news-comparison-heading').setAttribute('tabindex','-1');
        $('news-comparison-heading').focus({preventScroll:true});
        $('news-detail').closest('section').scrollIntoView({block:'start'});
      } else $('news-rows').querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
    }
    const replay=e.target.closest('[data-news-replay]');
    if (replay) {
      const h=analyze(access(pickedDay).report).rows.find(h=>h.id===pickedId);
      const time=Date.parse(h.publishedAt);
      selectedMarker=time>=ctx.start && time<=ctx.end?h.id:null; trackKey=null;
      onReplay(replay.dataset.newsReplay,Number.isFinite(time) && time>=ctx.start && time<=ctx.end?time:null);
    }
    if (e.target.closest('[data-news-more]')) {rowLimit+=25; board();}
    if (e.target.closest('[data-news-retry]')) {const rec=access(pickedDay);rec.checked=0;rec.error=false;board();}
  };
  $('news-detail').onchange=e=>{if (e.target.id==='news-topic'){pickedTopic=e.target.value;board();$('news-topic')?.focus();}};
  $('news-track').onclick=e=>{
    const marker=e.target.closest('[data-pub-time]');
    if (marker) chooseMarker(markerRows.find(h=>Date.parse(h.publishedAt)===Number(marker.dataset.pubTime)));
  };
  $('news-context').onchange=e=>{if(e.target.id==='news-marker-picker')chooseMarker(markerRows.find(h=>h.id===e.target.value));};
  $('news-context').onclick=e=>{
    if (!e.target.closest('[data-open-headline]')) return;
    const h=markerRows.find(h=>h.id===selectedMarker);
    if (h) { pickedDay=dayOf(h.publishedAt);pickedId=h.id;pickedTopic=ctx.topicId;pickedOutlet='';rowLimit=25;onOpen(); }
  };
  function update(next) {
    if (ctx?.data.mode!==next.data.mode) {
      pickedDay=next.data.mode==='sample'?sampleDate:dayOf(Date.now());
      pickedId=undefined;pickedTopic=undefined;pickedOutlet='';rowLimit=25;
      boardKey=trackKey=null;selectedMarker=null;
    }
    ctx=next;
    if (ctx.view==='news') board();
    if (ctx.view==='replay') return track();
    if (ctx.view==='live') scheduleExpiry(Infinity);
    return noTimes;
  }
  return {update};
}
