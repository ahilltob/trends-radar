import { icon, stampIcons } from './icons.mjs';
import { GOOGLE_CATALOG } from './geo/places.mjs';
import { SAMPLE, samplePostsForPlace, sampleRankHistory } from './sample.mjs';
import { mountLive } from './live.mjs';
import { renderMap, zoomMap, resetMap, focusMap } from './map.mjs';
import { indexRankHistory, loadRankHistory, rankAt } from './rank-history.mjs';
import { stepMs, timelineBars, replayStops, nextReplayTime, latestReplayTime, topicReplayWindow } from './timeline.mjs';
import { indexReport, firstReplaySighting } from './replay-index.mjs';
import { relatedGoogleTopics } from './related-google.mjs';
import { mergeLiveDelta, unpackLiveReport } from './observation-wire.mjs';
import { mountNews, headlineExpiry } from './news.mjs';
import { mountAsk } from './ask-ui.mjs';
import { mountFeedNotice } from './feed-notice.mjs';
import { trendContext, xPostsPath, xRankingPlace } from './trend-context.mjs';
import { emptyPostDescription, postAreaLabel, postScopeDescription, postTimeLabel, postWindowLabel } from './x-post-display.mjs';

const $ = id => document.getElementById(id);
const asset = path => globalThis.TRENDS_RADAR_ASSETS?.[path] || path;
const offlineFile = location.protocol === 'file:' || Boolean(globalThis.TRENDS_RADAR_OFFLINE);
const localSetup = offlineFile || ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const dateFmt = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto',weekday:'short',month:'short',day:'numeric',year:'numeric'});
const shortDate = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto',month:'short',day:'numeric'});
const timeFmt = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto',hour:'numeric',minute:'2-digit'});
const secondsFmt = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto',hour:'numeric',minute:'2-digit',second:'2-digit'});
const tickFmt = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto',hour:'numeric'});
const formatTime = t => timeFmt.format(new Date(t));
const replayTime = t => t % 60_000 ? secondsFmt.format(t) : formatTime(t);
const formatDate = t => dateFmt.format(new Date(t));
const kindNames = {country:'Country',province:'Province',territory:'Territory',state:'State',district:'District',metro:'U.S. metro',city:'City'};
const emptyCollectedReport = {mode:'live',topics:[],observations:[],locations:GOOGLE_CATALOG.map(place=>({...place,source:'google'}))};
const startupTime = Date.now();
const state = {data:offlineFile?SAMPLE:emptyCollectedReport,view:'live',source:'both',topicId:offlineFile?'aurora':null,
  now:offlineFile?Date.parse(SAMPLE.initialTime):startupTime,start:offlineFile?Date.parse(SAMPLE.start):startupTime,
  end:offlineFile?Date.parse(SAMPLE.end):startupTime,country:'all',level:'all',selectedId:null,speed:1,playing:false,search:''};
let frame = [], places = [], replayRows = [], interval, liveRefresh, modeVersion = 0, dialogVersion=0;
const rankCache = new Map();
let rankRevision = '', currentHistory = null, rankById = new Map();
const sampleIndex = indexReport(SAMPLE);
let reportIndex = offlineFile ? sampleIndex : indexReport(state.data);
let observations = reportIndex.rows, locationIndex = reportIndex.locations;
const activeTopic = () => reportIndex.topics.get(state.topicId);
function useIndex(index) {
  reportIndex = index; observations = index.rows; locationIndex = index.locations;
}
const sourceTitle = {google:'Google Trends', x:'X Trends', both:'Google + X'};
const sourceName = () => sourceTitle[state.source];
const levelKinds = {
  all: null, region: ['province','territory','state','district'], country: ['country'], metro: ['metro'], city: ['city'],
};
let liveController;
let news;
let ask;
let pinnedHeadline = null, pinExpires = Infinity;
let feedStart = state.start, feedEnd = state.end;
let replayScope = {};
let collectedMapLoad = false;
let userScrubbed = false;
let pendingReplay = null;
function pinHeadline(article) {
  pinnedHeadline = article;
  pinExpires = article ? headlineExpiry(article) : Infinity;
  const firstSighting = firstReplaySighting(reportIndex.byTopic.get(state.topicId), locationIndex, replayScope);
  const range = topicReplayWindow(feedStart, feedEnd, firstSighting, article?.publishedAt);
  state.start = range.start;
  state.end = range.end;
  state.now = Math.max(state.start, Math.min(state.end, state.now));
  return range;
}
function openTopicWindow(topicId, article=null) {
  userScrubbed = false;
  state.topicId = topicId;
  replayScope = {source:state.source, country:state.country, kinds:levelKinds[state.level]};
  state.now = pinHeadline(article).cursor;
}
function updateNews() {
  if (pinnedHeadline && pinExpires <= Date.now()) pinHeadline(null);
  return news.update({view:state.view, data:state.data, index:reportIndex, topicId:state.topicId,
    now:state.now, start:state.start, end:state.end, pinnedHeadline, pinExpires});
}

const isSample = () => state.data.mode==='sample';
const countryName = country => country === 'CA' ? 'Canada' : 'United States';
const historyAt = time => currentHistory && Math.min(time,feedEnd) <= currentHistory.through ? currentHistory.index : null;
const coverageNote = () => !pinnedHeadline ? '' :
  state.now < (observations[0]?.at ?? feedStart) ? 'Before the first saved trend sighting' :
  state.now > feedEnd ? 'After the last saved feed check' : '';
function setMapBusy(id, busy) {
  const label = $(id+'-loading');
  const hidden = !busy;
  if (label.hidden === hidden) return;
  $(id).setAttribute('aria-busy', String(busy));
  label.hidden = hidden;
  label.textContent = busy ? 'Loading complete trend map data…' : '';
}
function updateMapLoading() {
  setMapBusy('live-map', collectedMapLoad);
  const waitingForRanks = currentHistory?.pending && !coverageNote() && !historyAt(state.now);
  setMapBusy('map', collectedMapLoad || Boolean(waitingForRanks));
}
function pause() { clearTimeout(interval); state.playing=false; renderPlay(); }
function renderPlay() {
  $('play').innerHTML=icon(state.playing?'pause':'play',14)+'<span>'+(state.playing?'Pause':'Play')+'</span>';
  $('play').setAttribute('aria-label',state.playing?'Pause replay':'Play replay');
  $('play').disabled=!state.data.observations.length || state.end<=state.start || !historyAt(state.now);
}
function startClock() {
  clearTimeout(interval);
  let origin = performance.now(), from = state.now;
  const rate = stepMs * state.speed / 1200;
  function schedule() {
    const next = nextReplayTime(timeline.stops, state.start, state.end, state.now);
    const due = origin + (next - from) / rate;
    interval = setTimeout(() => {
      const through = Math.max(next, from + (performance.now() - origin) * rate);
      const cursor = latestReplayTime(timeline.stops, state.start, state.end, through);
      if (!historyAt(cursor)) {
        if (currentHistory?.error) { pause(); return; }
        from = state.now;
        origin = performance.now();
        interval = setTimeout(schedule, 100);
        return;
      }
      state.now = cursor;
      renderFrame();
      if (state.now >= state.end) pause();
      else schedule();
    }, Math.max(16, due - performance.now()));
  }
  schedule();
}
function showMenu(id,button) {
  const opening=$(id).hidden; closeMenus();
  $(id).hidden=!opening; $(button).setAttribute('aria-expanded',String(opening));
}
function closeMenus(){
  for (const [id,button] of [['mode-menu','mode-button'],['geo-menu','geo-button']]) {$(id).hidden=true;$(button).setAttribute('aria-expanded','false');}
}
function modal(title,html) {
  pause(); closeMenus(); dialogVersion++;
  $('dialog-title').textContent=title; $('dialog-content').innerHTML=html;
  if(!$('dialog').open) $('dialog').showModal();
  return dialogVersion;
}
function closeDialog() { dialogVersion++; if($('dialog').open) $('dialog').close(); }
async function readJson(response) {
  const json=response.headers.get('content-type')?.includes('application/json');
  if(!response.ok) {
    const data=json ? await response.json().catch(()=>null) : null;
    throw Object.assign(new Error(data?.error || 'The request could not be completed.'),{status:response.status});
  }
  if(!json) throw new Error('The feed service returned an unreadable response. Please try again.');
  return response.json();
}
function readApi(path, signal) {
  const timeout = AbortSignal.timeout(18_000);
  return fetch(path,{cache:'no-store',signal:signal ? AbortSignal.any([signal,timeout]) : timeout}).then(readJson);
}
let savedReport = null, currentReportRequest = null, fullReportRequest = null;
async function readLiveReport({ full = false } = {}) {
  const wantFull = full || Boolean(savedReport && !savedReport.currentOnly);
  if (wantFull && fullReportRequest) return fullReportRequest;
  if (!wantFull && currentReportRequest) return currentReportRequest;
  const run = (async () => {
    const params = new URLSearchParams();
    if (!wantFull) {
      params.set('current', '1');
      if (savedReport?.revision) params.set('since', savedReport.revision);
    } else if (savedReport && !savedReport.currentOnly && savedReport.revision) {
      params.set('since', savedReport.revision);
      params.set('delta', '1');
    }
    const qs = params.toString();
    const path = qs ? '/api/live?' + qs : '/api/live';
    const response = await fetch(path, {headers:{'X-Radar-Format':'compact'}, cache:'no-store', signal:AbortSignal.timeout(30_000)});
    const raw = await readJson(response);
    if (!wantFull && savedReport && !savedReport.currentOnly) return savedReport;
    if (raw.unchanged && savedReport && raw.revision === savedReport.revision) {
      if (raw.status) savedReport.status = raw.status;
      return savedReport;
    }
    let data = raw.delta ? mergeLiveDelta(savedReport, raw) : unpackLiveReport(raw);
    if (!data) {
      const fullRes = await fetch('/api/live', {headers:{'X-Radar-Format':'compact'}, cache:'no-store', signal:AbortSignal.timeout(30_000)});
      data = unpackLiveReport(await readJson(fullRes));
    }
    if (![data.observations,data.topics,data.locations].every(Array.isArray)) throw new Error('Invalid live feed report.');
    if (!wantFull && savedReport && !savedReport.currentOnly) return savedReport;
    savedReport = data;
    return savedReport;
  })();
  if (wantFull) {
    fullReportRequest = run;
    try { return await run; } finally { fullReportRequest = null; }
  }
  currentReportRequest = run;
  try { return await run; } finally { currentReportRequest = null; }
}
function selectHistory(force=false) {
  if (!state.topicId) { currentHistory = null; return; }
  const key = state.data.mode + '|' + state.topicId;
  const cached = rankCache.get(key);
  const revision = isSample() ? 'sample' : rankRevision;
  const through = feedEnd;
  if (cached && (cached.pending || (!force && cached.revision === revision))) { currentHistory = cached; return; }
  // Keep existing, timestamped frames usable while a newer journal page loads.
  const entry = { revision, index: cached?.index, through: cached?.through ?? -Infinity, error: false };
  currentHistory = entry;
  rankCache.delete(key);
  rankCache.set(key, entry);
  // Keep recent stories fast to revisit without retaining the entire journal.
  if (rankCache.size > 6) {
    const oldest = rankCache.keys().next().value;
    rankCache.get(oldest).controller?.abort();
    rankCache.delete(oldest);
  }
  if (isSample()) {
    entry.index = indexRankHistory(sampleRankHistory(state.topicId).feeds);
    entry.through = Infinity;
    return;
  }
  entry.pending = true;
  entry.controller = new AbortController();
  const signal = entry.controller.signal;
  loadRankHistory(state.topicId, path => readApi(path, signal), signal)
    .then(index => { entry.index = index; entry.through = through; })
    .catch(() => { entry.error = true; })
    .finally(() => {
      entry.pending = false;
      if (currentHistory !== entry || state.view !== 'replay') return;
      if (entry.error && !historyAt(state.now)) pause();
      if (!entry.error && entry.revision !== rankRevision) selectHistory();
      renderFrame();
      renderPlay();
      if (state.playing) startClock();
    });
}
let placeReport, placeFilter, rowPlaces, rowTopic, placeIds = new Set();
function updateLocations() {
  const level=levelKinds[state.level], filters=[state.source,state.country,state.level].join('|');
  if (placeReport !== reportIndex || placeFilter !== filters) {
    placeReport = reportIndex; placeFilter = filters;
    places=state.data.locations.filter(loc=>
    (state.source==='both' || loc.source===state.source) &&
    (state.country==='all' || loc.country===state.country) &&
    (!level || level.includes(loc.kind)) &&
    (!['unsupported','unverified'].includes(loc.directoryStatus) || reportIndex.recordedIds.has(loc.id))
    );
    placeIds=new Set(places.map(loc=>loc.id));
  }
  if (rowTopic !== state.topicId || rowPlaces !== places) {
    rowTopic=state.topicId; rowPlaces=places;
    replayRows=(reportIndex.byTopic.get(state.topicId) || []).filter(row=>placeIds.has(row.locationId));
  }
  if(!placeIds.has(state.selectedId)) state.selectedId=null;
}
let feedMenuPlaces;
function renderFeedSelect() {
  if (feedMenuPlaces === places) return;
  feedMenuPlaces = places;
  const options = [['all','All feed levels'],['country','Countries']];
  if(state.source!=='x') {
    options.push(['region','States, provinces & territories']);
    if(state.country!=='CA') options.push(['metro','U.S. metros']);
  }
  if(state.source!=='google') options.push(['city','X cities']);
  $('level').innerHTML=options.map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('');
  $('level').value=state.level;
  const country=state.country==='all'?'Canada + U.S.':countryName(state.country);
  const levelText={all:'',region:' · Regions',country:' · Countries',metro:' · Metros',city:' · Cities'};
  $('geo-label').textContent=country+levelText[state.level];
  for(const b of document.querySelectorAll('[data-country]')) b.classList.toggle('chosen',b.dataset.country===state.country);
  $('feed-jump').innerHTML='<option value="">Find a feed…</option>'+[...places].sort((a,b)=>a.name.localeCompare(b.name)).map(loc=>
    '<option value="'+esc(loc.id)+'">'+esc(loc.name)+' · '+esc(kindNames[loc.kind])+' · '+esc(sourceTitle[loc.source])+'</option>').join('');
}
let featuredTopic, listTopics, listSelectedId, listSearch, storyMatches = [], visibleStories = 0;
let relatedIndex, relatedScope, featuredTitle;
const storyPageSize = 40;
function appendStoryPage() {
  const list = $('story-list');
  list.querySelector('[data-more-stories]')?.remove();
  const rows = storyMatches.slice(visibleStories, visibleStories + storyPageSize);
  visibleStories += rows.length;
  list.insertAdjacentHTML('beforeend',rows.map(t=>{
    const image=t.image?'<img src="'+esc(asset(t.image.replace(/\.jpg$/,'-thumb.jpg')))+'" alt="">':'<span class="image-fallback">'+icon('activity',19)+'</span>';
    return '<button class="story-row" data-topic="'+esc(t.id)+'">'+image+'<span><b>'+esc(t.title)+'</b><small>'+esc(t.category || 'Collected trend')+'</small></span>'+icon('right',16)+'</button>';
  }).join(''));
  if (visibleStories < storyMatches.length)
    list.insertAdjacentHTML('beforeend','<button type="button" class="text-btn" data-more-stories>Show more stories</button>');
  if (!storyMatches.length && state.search) list.innerHTML='<p class="empty">No matching stories.</p>';
}
function syncPostsButton() {
  const firstX = reportIndex.firstX.get(state.topicId);
  const show = state.source !== 'google' && firstX !== undefined && firstX <= state.now;
  const button = $('view-posts');
  if (show && !button) {
    $('feature-wrap').insertAdjacentHTML('beforeend','<button class="posts-action" id="view-posts">'+icon('message',14)+'View X posts</button>');
    $('view-posts').onclick=()=>viewPosts(state.topicId);
  } else if (!show && button) button.remove();
}
function renderStories() {
  const topic=activeTopic();
  const googleRow=state.source==='google' && reportIndex.byTopic.get(state.topicId)?.find(row=>
    row.source==='google' && (state.country==='all' || locationIndex.get(row.locationId)?.country===state.country));
  const title=googleRow?.title || topic?.title || '';
  $('mobile-topic').textContent=title;
  $('story-count').textContent=state.data.topics.length;
  if ((featuredTopic !== topic || featuredTitle !== title) && topic) {
    const image=topic.image?'<img src="'+esc(asset(topic.image))+'" alt="">':'';
    const extra=topic.category || 'Collected trend';
    $('feature-wrap').innerHTML='<div class="featured">'+image+'<span class="selected-label">'+icon('check',11)+'Selected story</span><div><h3>'+esc(title)+'</h3><p>'+esc(extra)+'</p></div></div><button type="button" class="ask-story" data-ask-story>'+icon('message',14)+'Why is this trending?</button>';
  } else if (!topic && !$('feature-wrap').querySelector('.empty')) $('feature-wrap').innerHTML='<p class="empty">Stories appear here after a feed is collected.</p>';
  featuredTopic = topic;
  featuredTitle = title;
  const preferredCountry=state.country==='all' ? liveController?.selectedPlace()?.country : state.country;
  const scope=[state.topicId,state.country,preferredCountry].join('|');
  if (relatedIndex!==reportIndex || relatedScope!==scope) {
    relatedIndex=reportIndex;
    relatedScope=scope;
    const links=relatedGoogleTopics(reportIndex,state.topicId,{country:state.country,preferredCountry});
    const box=$('related-google');
    box.hidden=!links.length;
    box.innerHTML=links.length ? '<h3>Related Google searches</h3>'+links.map(({title,topicId,first,place})=>
      '<button type="button" class="story-row" data-google-topic="'+esc(topicId)+'" data-feed="'+esc(place.id)+'" data-at="'+first.at+'"><span><b>'+esc(title)+'</b><small>First seen in '+esc(place.name)+' · '+esc(shortDate.format(first.at))+', '+esc(formatTime(first.at))+' ET</small></span>'+icon('right',16)+'</button>').join('') : '';
  }
  syncPostsButton();
  if (listTopics === state.data.topics && listSelectedId === state.topicId && listSearch === state.search) return;
  listTopics=state.data.topics; listSelectedId=state.topicId; listSearch=state.search;
  const term = listSearch.toLowerCase();
  storyMatches=listTopics.filter(t=>t.id!==listSelectedId && (!term || t.title.toLowerCase().includes(term)));
  visibleStories=0;
  $('story-list').replaceChildren();
  appendStoryPage();
}
const timeline = { rows: null, index: null, bars: [], stops: [] };
function renderTimeline() {
  const publicationTimes=updateNews();
  const { start, end, now } = state;
  const span = Math.max(1, end - start);
  const boundsChanged = start !== timeline.start || end !== timeline.end;
  const rowsChanged = replayRows !== timeline.rows;
  const index = currentHistory?.index;
  const historyComplete = index && currentHistory.through >= Math.min(end, feedEnd);
  const hint = historyComplete ? 'Bar height counts feeds that listed this topic at least once in the interval. Select a bar to jump to its first recorded listing.'
    : currentHistory?.error ? 'Some saved checks could not be loaded. The bars show the listings available.'
    : currentHistory ? 'Loading saved checks. The bars show the listings available so far.' : 'No saved listings.';
  if ($('timeline-hint').textContent !== hint) $('timeline-hint').textContent = hint;
  if (boundsChanged || rowsChanged || timeline.index !== index) {
    timeline.bars = timelineBars(replayRows, start, end, index, placeIds);
    const max = Math.max(1, ...timeline.bars.map(bar => bar.count));
    $('histogram').innerHTML = timeline.bars.map(bar => {
      const style = 'left:' + (bar.at-start)/span*100 + '%;--width:' + (bar.until-bar.at)/span*100 + '%;--height:' + bar.count/max*100 + '%';
      const first = formatDate(bar.at) + ' ' + replayTime(bar.at);
      const last = formatDate(bar.at)===formatDate(bar.lastAt) ? replayTime(bar.lastAt) : formatDate(bar.lastAt)+' '+replayTime(bar.lastAt);
      const when = bar.at===bar.lastAt ? 'at '+first : 'from '+first+' to '+last;
      const label = bar.count + (bar.count===1?' feed listed':' feeds listed')+' this topic in saved checks '+when+' ET. Jump to the first check.';
      return '<button type="button" style="'+style+'" data-at="'+bar.at+'" aria-label="'+esc(label)+'" title="'+esc(label)+'"><i></i></button>';
    }).join('');
    timeline.nodes = [...$('histogram').children];
    timeline.lastPaint = -Infinity;
  }
  if (rowsChanged || timeline.index !== index || timeline.publicationTimes !== publicationTimes) {
    timeline.stops = replayStops(index, replayRows);
    if (publicationTimes.length) timeline.stops=[...new Set([...timeline.stops,...publicationTimes])].sort((a,b)=>a-b);
    timeline.publicationTimes=publicationTimes;
    timeline.index = index;
  }
  if (boundsChanged) {
    $('time-ticks').innerHTML=[0,.2,.4,.6,.8,1].map(value=>{const t=new Date(start+(end-start)*value);
      return '<span style="left:'+value*100+'%">'+esc(span>48*3600000?shortDate.format(t):(t.getUTCMinutes()===0?tickFmt.format(t):formatTime(t)))+'</span>';}).join('');
  }
  timeline.rows = replayRows;
  timeline.start = start;
  timeline.end = end;
  for (let i=0; i<timeline.bars.length; i++) {
    const at=timeline.bars[i].at;
    if ((at<=timeline.lastPaint)!==(at<=now)) timeline.nodes[i].classList.toggle('past',at<=now);
  }
  timeline.lastPaint = now;
  const scrubber = $('scrubber');
  scrubber.disabled = !observations.length || start===end;
  scrubber.max = (end-start)/stepMs;
  scrubber.value = (now-start)/stepMs;
  scrubber.style.setProperty('--pct', (now-start)/span*100+'%');
  scrubber.setAttribute('aria-valuetext',formatDate(now)+' '+replayTime(now)+' Eastern');
  $('time').innerHTML=esc(replayTime(now))+'<small>ET</small>';
  $('date').textContent=formatDate(now);
}
function feedMark(loc) {
  const scope = loc.source==='x' ? (loc.kind==='country'?'x-country':'x-city')
    : loc.kind==='country' ? 'national' : loc.kind==='metro' ? 'local' : 'region';
  return '<i class="feed-mark '+scope+'" aria-hidden="true"></i>';
}
function renderLegend() {
  const google = state.source !== 'x', x = state.source !== 'google';
  const level = state.level;
  $('legend-region').hidden = !google || !['all','region'].includes(level);
  $('legend-national').hidden = !google || !['all','country'].includes(level);
  $('legend-x-country').hidden = !x || !['all','country'].includes(level);
  $('legend-local').hidden = !google || !['all','metro'].includes(level) || state.country === 'CA';
  $('legend-x-city').hidden = !x || !['all','city'].includes(level);
  $('region-label').textContent = ({all:'Google region', CA:'Google province / territory', US:'Google state / district'})[state.country];
}
function drillLevel(loc) {
  if(loc.source!=='google')return null;
  if(loc.kind==='country')return 'region';
  if(['state','district'].includes(loc.kind) && state.data.locations.some(
    place=>place.kind==='metro' && place.regionIds?.includes(loc.id)
  ))return 'metro';
  return null;
}
function renderSelection(){
  const loc=locationIndex.get(state.selectedId);
  if(!loc){$('map-detail').hidden=true;return;}
  const hit=frame.find(row=>row.locationId===loc.id);
  const rank=rankById.get(loc.id);
  const stamp=t=>shortDate.format(new Date(t))+' at '+formatTime(t)+' ET';
  const details=[];
  if (coverageNote()) details.push(coverageNote());
  else if (!historyAt(state.now)) details.push(currentHistory?.error?'Feed positions unavailable':'Loading feed positions…');
  else if (rank?.time) {
    const position=rank.rank!=null?'#'+rank.rank+(rank.total!=null?' of '+rank.total:''):'Unlisted';
    details.push(position+' · '+stamp(rank.time));
  } else details.push('No recorded position by this time');
  if (rank?.failedAt) details.push('Poll failed · '+stamp(rank.failedAt));
  if (hit) details.push('First seen in this feed · '+stamp(hit.time));
  const level=drillLevel(loc);
  const action=level==='region'?'Explore regional feeds':level==='metro'?'Explore metro feeds':'Zoom to feed';
  $('map-detail').innerHTML='<button class="icon-btn" data-detail-close aria-label="Dismiss location">'+icon('close',14)+'</button><strong>'+esc(loc.name)+'</strong><span>'+esc(sourceTitle[loc.source])+' · '+esc(kindNames[loc.kind])+' · '+esc(countryName(loc.country))+'</span>'+details.map(line=>'<div>'+esc(line)+'</div>').join('')+'<button class="text-btn" data-focus>'+action+'</button>';
  $('map-detail').hidden=false;
}
function selectPlace(id,focus=false){
  const loc=locationIndex.get(id); if(!loc)return;
  state.selectedId=id;
  renderFrame();
  if(focus)focusMap($('map'),loc);
}
function renderFrame(){
  if (pinnedHeadline && pinExpires <= Date.now()) pinHeadline(null);
  frame=replayRows.filter(row=>Date.parse(row.time)<=state.now);
  const firstSeen=new Map(frame.map(row=>[row.locationId,row.time]));
  rankById=new Map();
  const activeIds=new Set();
  const outside=coverageNote();
  const history=outside ? null : historyAt(state.now);
  let googleCount=0;
  for (const place of places) {
    const rank=rankAt(history?.get(place.id),state.now);
    if (rank || firstSeen.has(place.id)) {
      rankById.set(place.id,{...rank,firstSeenAt:firstSeen.get(place.id) || null});
    }
    if (rank?.rank != null) {
      activeIds.add(place.id);
      if (place.source==='google') googleCount++;
    }
  }
  const newestIds=new Set(frame.filter(row=>Date.parse(row.time)>state.now-stepMs).map(row=>row.locationId));
  renderMap($('map'),{mode:'replay',locations:places,activeIds,newestIds,rankById,source:state.source,selectedId:state.selectedId,onSelect:id=>selectPlace(id),view:state.country});
  updateMapLoading();
  if (outside) $('map-count').textContent=outside;
  else if (currentHistory?.error) {
    $('map-count').innerHTML=history
      ? 'Showing saved positions · <button type="button" class="text-btn" data-rank-retry>Retry update</button>'
      : 'Positions unavailable · <button type="button" class="text-btn" data-rank-retry>Retry</button>';
  }
  else if (collectedMapLoad || (currentHistory && !history)) $('map-count').textContent='Loading positions…';
  else $('map-count').textContent=state.source==='both' ? googleCount+' Google · '+(activeIds.size-googleCount)+' X'
    : activeIds.size+' '+(activeIds.size===1?'feed':'feeds')+' listing this topic';
  renderTimeline();
  const newest=[...frame].reverse();
  $('sightings').innerHTML=newest.slice(0,5).map(row=>{const loc=locationIndex.get(row.locationId);
    return '<button class="sighting" data-place="'+esc(loc.id)+'">'+feedMark(loc)+'<span class="locname">'+esc(loc.name)+'</span><small>'+esc((loc.source==='google'?'Google':'X')+' · '+kindNames[loc.kind])+'</small><time>'+esc(formatTime(row.time))+'</time></button>';
  }).join('') || '<p class="empty">'+(!observations.length?'Waiting for live collection.':'No sightings by this time.')+'</p>';
  $('show-all').disabled=!newest.length;
  renderSelection();
  syncPostsButton();
}
function render() {
  const browsing=state.view==='live';
  const headlines=state.view==='news';
  $('live-view').hidden=!browsing;
  $('replay-view').hidden=state.view!=='replay';
  $('news-view').hidden=!headlines;
  for(const view of ['live','replay','news']){
    const tab=$('nav-'+view);
    tab.classList.toggle('current',state.view===view);
    if(state.view===view)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  }
  const title=browsing?'Live map':headlines?'Headlines':'Replay explorer';
  document.title='Trends Radar | '+title;
  $('view-title').textContent=title;
  $('view-description').textContent=browsing
    ? 'Explore the latest Google searches and X conversations across Canada and the U.S.'
    : headlines?'Compare publisher coverage with searches and conversations across Canada and the U.S.':'Pick a story to replay its feed positions on Google and X.';
  $('mode-label').textContent=isSample()?'Sample data':'Collected feeds';
  $('mode-button').classList.toggle('live',!isSample());
  $('ask-launch').disabled=state.data===emptyCollectedReport;
  for(const b of document.querySelectorAll('[data-mode]'))b.classList.toggle('chosen',b.dataset.mode===state.data.mode);
  const archive = !isSample() && state.data.archive?.frozen ? state.data.archive : null;
  const archiveBanner = $('archive-notice');
  if (archiveBanner) {
    archiveBanner.hidden = !archive;
    if (archive) {
      const label = archive.label || 'Dec 5–12, 2026';
      $('archive-notice-text').textContent =
        'Demo collected from one week of live feeds (' + label + ') to show how Trends Radar works. Live collection is paused; the Live map shows the final saved snapshots.';
    }
  }
  $('footer-status').textContent=isSample()?'Sample data · Fictional feed snapshots':
    archive?'Demo archive · Saved snapshots ('+(archive.label || 'Dec 5–12, 2026')+')':'Collected data · Saved feed snapshots';
  if(browsing || headlines){
    document.documentElement.style.setProperty('--accent','#9de3cb');
    document.documentElement.style.setProperty('--accent-rgb','157,227,203');
    updateNews();
    if(browsing)liveController?.update(state.data);
    return;
  }
  for(const source of ['google','x','both'])$(source+'-tab').setAttribute('aria-pressed',String(state.source===source));
  document.documentElement.style.setProperty('--accent',state.source==='x'?'#c19cec':'#9de3cb');
  document.documentElement.style.setProperty('--accent-rgb',state.source==='x'?'193,156,236':'157,227,203');
  updateLocations();selectHistory();renderFeedSelect();renderLegend();renderStories();renderFrame();renderPlay();
}
function setView(view) {
  closeMenus();closeDialog();
  if(view!=='replay')pause();
  state.view=view;
  render();
  if (view !== 'live') ensureFullReport();
  window.scrollTo({top:0,behavior:'instant'});
}
function replayTopic(topicId, article=null, {source='both',country='all'}={}) {
  if(!reportIndex.topics.has(topicId)) {
    if (needsFullArchive()) {
      pendingReplay = {topicId, article, opts:{source, country}};
      setView('replay');
    }
    return;
  }
  pendingReplay = null;
  pause();
  state.source=source;state.country=country;state.level='all';state.selectedId=null;
  openTopicWindow(topicId,article);
  state.search='';$('story-search').value='';
  setView('replay');
  resetMap($('map'));
  if(article)$('timeline-heading').closest('section').scrollIntoView({block:'nearest',behavior:'instant'});
}
const collectorInstructions='<p>In the project folder, copy <code>.env.example</code> to <code>.env</code>. Set <code>GOOGLE_LIVE_ENABLED=true</code> for Google. To authorize paid X reads, add your server-side <code>X_BEARER_TOKEN</code> and set <code>X_PAID_COLLECTION_ENABLED=true</code>. Restart the server with <code>node server/main.mjs</code>.</p>';
function showStatusBody(status) {
  const info=offlineFile?'This edition includes Live and Replay with bundled sample data. Run the local server for collected feeds.'
    : status?.archive?.frozen
      ? 'Live collection is paused for this one-week demo archive (' + (status.archive.label || 'Dec 5–12, 2026') + '). Each feed displays its final saved snapshot.'
      : 'Each feed records when a topic was first seen.';
  let html='<p>'+info+'</p>';
  for(const [source,name,cadence] of [['google','Google Trends','Every 15 minutes'],['x','X Trends','Hourly']]){
    const detail=status?.[source];
    const scopes=source==='google'?'Countries, provinces, territories, states, D.C., and 13 U.S. metros':'Verified country and city feeds in Canada and the U.S.';
    html+='<div class="status-row"><strong>'+icon(source,16)+name+'<span class="state">'+esc(detail?.state || (offlineFile?'Offline edition':'Unavailable'))+'</span></strong><small>'+scopes+' · '+cadence+'</small>';
    if(detail?.enabled)html+='<small>'+detail.successfulLocations+' successful · '+detail.failedLocations+' failed · '+detail.skippedLocations+' skipped</small>';
    if(detail?.lastSuccessAt)html+='<small>Last success '+esc(formatDate(detail.lastSuccessAt))+' at '+esc(formatTime(detail.lastSuccessAt))+' ET</small>';
    if(detail?.lastError) html+='<small>'+esc(detail.lastError)+'</small>';
    if(detail?.unconfirmedCountries?.length)html+='<small>Unconfirmed national feeds: '+esc(detail.unconfirmedCountries.join(', '))+'</small>';
    if(detail?.unconfirmedCities?.length)html+='<small>Unavailable in location list: '+esc(detail.unconfirmedCities.join(', '))+'</small>';
    html+='</div>';
  }
  return localSetup ? html+'<details><summary>Local setup</summary>'+collectorInstructions+'</details>' : html;
}
async function showStatus() {
  const version=modal('Feed status',offlineFile?showStatusBody(null):'<p>Checking feed status…</p>');
  if(offlineFile)return;
  try{const status=await readApi('/api/status');if(dialogVersion===version)$('dialog-content').innerHTML=showStatusBody(status);}
  catch(err){if(dialogVersion===version)$('dialog-content').innerHTML='<p>'+esc(err.message)+'</p>'+showStatusBody(null);}
}
function showGuide(){
  modal('Tuesday demo guide','<ol><li>In <strong>Live</strong>, open <strong>Canada</strong> to compare its national Google and X lists. Each list shows its latest snapshot time. You can also scroll in from the opening map to reveal provinces and states.</li><li>Click <strong>Ontario</strong> for provincial searches. Zoom closer and click <strong>Toronto</strong> or <strong>Ottawa</strong> for its city feed. Scroll out to return to a wider view. Click an X topic to see example posts.</li><li>Choose <strong>Replay</strong> beside a topic. Press <strong>Play</strong> in <strong>Overlay</strong> to see Google and X together. You can switch layers or scrub the shared clock.</li><li>Open <strong>Headlines</strong> and choose <strong>Compare</strong> on a headline. Compare its publication time with the first saved Google and X sightings nearby in time. Choose <strong>Open replay</strong> to follow the topic on the map. Gold diamonds mark publisher timestamps.</li></ol><p>Colour shows the topic’s position in each feed at the replay time. Red means #1. The same position has the same colour on both sources. Select a country, region, metro circle or city diamond for its position, snapshot time and <strong>first seen in this feed</strong>.</p><p>Sample headlines, outlets, snapshots and posts are fictional. All times are Eastern.</p>');
}
async function viewPosts(topicId){
  const context=selectedTrendContext(topicId,'x');
  if(!context.topicId)return;
  const sample=isSample();
  const version=modal(context.topicTitle,'<p>Loading posts…</p>');
  try{
      const data=sample
      ? {posts:samplePostsForPlace(topicId, context.postPlaceId || context.placeId || context.country, context.observedAt || context.asOf)}
      : await readApi(xPostsPath(context));
    if(dialogVersion!==version)return;
      const range=postWindowLabel(data.window);
      const samplePlace=context.postPlaceName || context.placeName || context.country;
      const intro=sample ? 'Fictional sample X posts'+(samplePlace?' tagged in '+postAreaLabel(samplePlace):'')+'.' :
        postScopeDescription(data.searchScope,data.postRegion)+(range?' The selected window was '+range+'.':'');
      const cards=data.posts.map(post=>{
      const url=/^https:\/\/x\.com\/i\/web\/status\/\d+$/.test(post.url||'')?post.url:null;
      const handle=post.username?'@'+post.username.replace(/^@/,''):'';
        const posted=postTimeLabel(post.createdAt);
      const byline=[handle,posted,post.place?.full_name || post.place?.name].filter(Boolean).join(' · ');
      return '<article class="post-card"><b>'+esc(post.author || 'X user')+'</b><small>'+esc(byline)+'</small>'
        +'<p>'+esc(post.text)+'</p>'+(url?'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">Open on X</a>':'')+'</article>';
    }).join('');
      const empty=sample?'No fictional example posts'+(samplePlace?' are tagged in '+postAreaLabel(samplePlace):' are available')+' for this trend.':emptyPostDescription(data,context.mode);
      $('dialog-content').innerHTML=cards?'<p>'+esc(intro)+'</p>'+cards:'<p>'+esc(empty)+'</p>';
  }catch(err){if(dialogVersion===version)$('dialog-content').innerHTML='<p>'+esc(err.message)+'</p>';}
  if(dialogVersion===version && state.view==='live'){
    $('dialog-content').insertAdjacentHTML('beforeend','<button type="button" class="dialog-action" id="dialog-replay">Replay this topic</button>');
    $('dialog-replay').onclick=()=>replayTopic(topicId);
  }
}
function allSightings(){
  const topic=activeTopic();if(!topic)return;
  modal('Sightings by '+formatTime(state.now),'<p>'+esc(topic.title)+' · '+sourceName()+' · '+esc(formatDate(state.now))+'</p><table class="modal-table"><thead><tr><th>Location</th><th>Source / feed</th><th>First seen in this feed (ET)</th></tr></thead><tbody>'+frame.map(r=>{const l=locationIndex.get(r.locationId); return '<tr><td>'+esc(l.name)+'</td><td>'+esc(sourceTitle[r.source])+' · '+esc(kindNames[l.kind])+'</td><td>'+esc(shortDate.format(new Date(r.time)))+' · '+esc(formatTime(r.time))+'</td></tr>';}).join('')+'</tbody></table>');
}
let lastIndexedReport, liveIndex;
function applyLive(data, initial, { upgrading = false } = {}){
  const firstBatch=!observations.length;
  if (data !== lastIndexedReport) { liveIndex=indexReport(data); lastIndexedReport=data; }
  useIndex(liveIndex);
  const rows=observations;
  const latestCapture=(data.latestFeeds || []).reduce((latest,feed)=>Math.max(latest,Date.parse(feed.time)||0),0);
  const lastAttempt=(data.availability || []).reduce((latest,feed)=>Math.max(latest,Date.parse(feed.lastAttemptAt)||0),latestCapture);
  const min=rows.length?rows[0].at:(latestCapture||Date.now());
  const max=Math.max(min,lastAttempt,rows.at(-1)?.at || 0);
  rankRevision=data.revision ?? String(max);
  feedStart=Math.floor(min/stepMs)*stepMs; feedEnd=max;
  const topicChanged = !reportIndex.topics.has(state.topicId);
  if(topicChanged) state.topicId=data.topics[0]?.id || null;
  const range=pinHeadline(topicChanged ? null : pinnedHeadline);
  if(initial || firstBatch || topicChanged || (upgrading && !state.playing && !userScrubbed)) {
    state.now=state.view==='replay' ? range.cursor : state.end;
  }
  state.data=data;
}
function needsFullArchive() {
  return !offlineFile && !isSample() && state.data !== emptyCollectedReport && Boolean(state.data.currentOnly);
}
async function ensureFullReport() {
  if (!needsFullArchive()) return;
  const version = modeVersion;
  collectedMapLoad = true;
  updateMapLoading();
  try {
    const data = await readLiveReport({ full: true });
    if (version !== modeVersion) return;
    feedNotice.show();
    const upgrading = Boolean(state.data.currentOnly) && !data.currentOnly;
    applyLive(data, false, { upgrading });
    collectedMapLoad = false;
    if (pendingReplay && reportIndex.topics.has(pendingReplay.topicId)) {
      const next = pendingReplay;
      pendingReplay = null;
      replayTopic(next.topicId, next.article, next.opts);
    } else {
      pendingReplay = null;
      render();
    }
  } catch (error) {
    if (version === modeVersion) feedNotice.failed(error, state.data.mode, () => ensureFullReport());
  } finally {
    if (version === modeVersion) {
      const wasLoading = collectedMapLoad;
      collectedMapLoad = false;
      if (wasLoading && state.view === 'replay') renderFrame();
      else updateMapLoading();
    }
  }
}
function selectDataset(data) {
  pause();
  if (state.data.mode !== data.mode) ask?.reset();
  pinHeadline(null);
  currentHistory=null;
  replayScope={};
  state.source='both';state.selectedId=null;state.country='all';state.level='all';state.search='';
  if(data.mode==='live')applyLive(data,true);
  else{
    state.data=SAMPLE;useIndex(sampleIndex);feedStart=Date.parse(SAMPLE.start);
    feedEnd=Date.parse(SAMPLE.end);openTopicWindow('aurora');
    if(state.view!=='replay')state.now=Date.parse(SAMPLE.initialTime);
  }
  $('story-search').value='';
  resetMap($('map'));render();
}
const feedNotice = mountFeedNotice($('feed-notice'));
function watchCollector(version){
  clearInterval(liveRefresh);
  let refreshing=false;
  const refresh=async()=>{
    if (refreshing) return;
    refreshing=true;
    try {
      const wantFull = state.view !== 'live' || Boolean(savedReport && !savedReport.currentOnly);
      const latest=await readLiveReport({ full: wantFull });if(version!==modeVersion)return;
      feedNotice.show();
      if (latest !== state.data) {
        const upgrading = Boolean(state.data.currentOnly) && !latest.currentOnly;
        applyLive(latest,false,{ upgrading });
        render();
      } else {
        if(state.view==='live') liveController?.updateStatus();
        else updateNews();
        const archive = latest.archive?.frozen ? latest.archive : null;
        $('footer-status').textContent=archive
          ? 'Demo archive · Saved snapshots ('+(archive.label || 'Dec 5–12, 2026')+')'
          : 'Collected data · Saved feed snapshots';
      }
      if (latest.archive?.frozen) clearInterval(liveRefresh);
    }catch(error){if(version===modeVersion)feedNotice.failed(error, state.data.mode, refresh);}
    finally { refreshing=false; }
  };
  if (!state.data.archive?.frozen) liveRefresh=setInterval(refresh,30000);
  return refresh;
}
async function setMode(mode){
  closeMenus();
  if(mode==='live' && !isSample() && (collectedMapLoad || state.data!==emptyCollectedReport))return;
  const version=++modeVersion;
  if(mode==='sample'){
    pendingReplay=null;
    collectedMapLoad=false;clearInterval(liveRefresh);feedNotice.show();
    if(!isSample())selectDataset(SAMPLE);
    updateMapLoading();return;
  }
  if(offlineFile){
    modal('Connect collected feeds','<p>This file includes Live and Replay with sample data. Open the local project to collect Google and X feeds.</p>'+collectorInstructions);
    return;
  }
  try{
    feedNotice.show();
    if(savedReport) {
      selectDataset(savedReport);
      if (state.view !== 'live' && savedReport.currentOnly) ensureFullReport();
      watchCollector(version)();
      return;
    }
    collectedMapLoad=true;
    if(isSample())selectDataset(emptyCollectedReport);
    updateMapLoading();
    const data=await readLiveReport({ full: state.view !== 'live' });if(version!==modeVersion)return;
    applyLive(data,true);
    collectedMapLoad=false;
    render();
    watchCollector(version);
  }catch(err){if(version===modeVersion)feedNotice.failed(err, null, () => setMode('live'));}
  finally {
    if(version===modeVersion){
      const wasLoading=collectedMapLoad;
      collectedMapLoad=false;
      if(wasLoading && state.view==='replay')renderFrame();
      else updateMapLoading();
    }
  }
}

stampIcons();
$('geo-menu').insertAdjacentHTML('beforeend','<div class="menu-heading">Location</div><select class="feed-select" id="feed-jump" aria-label="Find a feed"></select>');
$('nav-live').onclick=()=>setView('live');
$('nav-replay').onclick=()=>{
  if(state.view!=='replay')openTopicWindow(state.topicId,pinnedHeadline);
  setView('replay');
};
$('nav-news').onclick=()=>setView('news');
$('status-btn').onclick=showStatus;$('help-btn').onclick=showGuide;$('show-all').onclick=allSightings;
$('close-dialog').onclick=closeDialog;$('dialog').addEventListener('close',()=>dialogVersion++);
$('dialog').addEventListener('click',e=>{if(e.target!==$('dialog'))return;const r=$('dialog').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeDialog();});
$('mode-button').onclick=()=>showMenu('mode-menu','mode-button');$('geo-button').onclick=()=>showMenu('geo-menu','geo-button');
$('mode-menu').onclick=e=>{const b=e.target.closest('[data-mode]');if(b)setMode(b.dataset.mode);};
$('geo-menu').onclick=e=>{
  const button=e.target.closest('[data-country]');
  if(!button)return;
  state.country=button.dataset.country;
  if(state.country==='CA' && state.level==='metro')state.level='region';
  state.selectedId=null;
  closeMenus();
  render();
};
$('level').onchange=e=>{state.level=e.target.value;closeMenus();render();};
$('feed-jump').onchange=e=>{const id=e.target.value;if(id){closeMenus();selectPlace(id,true);e.target.value='';}};
document.addEventListener('click',e=>{if(!e.target.closest('.popwrap'))closeMenus();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenus();});
for(const source of ['google','x','both'])$(source+'-tab').onclick=()=>switchSource(source);
function switchSource(source){
  if(source===state.source)return;
  if((source==='x' && ['region','metro'].includes(state.level)) || (source==='google' && state.level==='city'))state.level='all';
  state.source=source;state.selectedId=null;closeMenus();render();if(state.playing)startClock();
}
$('zoom-in').onclick=()=>zoomMap($('map'),1.4);$('zoom-out').onclick=()=>zoomMap($('map'),1/1.4);$('reset-map').onclick=()=>{state.selectedId=null;resetMap($('map'));renderFrame();};
$('play').onclick=()=>{if(state.playing){pause();return;}if(state.now>=state.end)state.now=state.start;state.playing=true;renderFrame();renderPlay();startClock();};
$('speed').onclick=()=>{state.speed=state.speed===4?1:state.speed*2;$('speed').textContent=state.speed+'×';if(state.playing)startClock();};
function seekReplay(time) {
  userScrubbed = true;
  pause();
  state.now = Math.max(state.start, Math.min(state.end, Math.round(time)));
  renderFrame();
}
$('scrubber').oninput=e=>seekReplay(state.start+Number(e.target.value)*stepMs);
$('scrubber').onkeydown=e=>{
  if (!['ArrowLeft','ArrowDown','ArrowRight','ArrowUp','Home','End'].includes(e.key)) return;
  e.preventDefault();
  if (e.key==='Home') seekReplay(state.start);
  else if (e.key==='End') seekReplay(state.end);
  else if (e.key==='ArrowLeft' || e.key==='ArrowDown') seekReplay(latestReplayTime(timeline.stops,state.start,state.end,state.now-1));
  else seekReplay(nextReplayTime(timeline.stops,state.start,state.end,state.now));
};
$('histogram').onclick=e=>{
  const bar = e.target.closest('button[data-at]');
  if (bar) seekReplay(Number(bar.dataset.at));
};
$('story-search-btn').onclick=()=>{const box=$('story-search-box');box.hidden=!box.hidden;if(!box.hidden)$('story-search').focus();else{state.search='';$('story-search').value='';renderStories();}};
$('story-search').oninput=e=>{state.search=e.target.value.trim();renderStories();};
$('related-google').onclick=e=>{
  const button=e.target.closest('[data-google-topic]');
  if(!button) return;
  const feed=locationIndex.get(button.dataset.feed);
  if(!feed) return;
  replayTopic(button.dataset.googleTopic,null,{source:'google',country:feed.country});
  seekReplay(Number(button.dataset.at));
  selectPlace(feed.id,true);
};
$('story-list').onclick=e=>{
  if(e.target.closest('[data-more-stories]')){
    const oldCount=visibleStories;
    appendStoryPage();
    $('story-list').children[oldCount]?.focus({preventScroll:true});
    return;
  }
  const b=e.target.closest('[data-topic]');
  if(b){
    openTopicWindow(b.dataset.topic);
    state.selectedId=null;state.search='';$('story-search').value='';
    render();
    if(state.playing)startClock();
  }
};
$('map-count').onclick=e=>{
  if (!e.target.closest('[data-rank-retry]')) return;
  selectHistory(true);
  render();
};
$('sightings').onclick=e=>{const b=e.target.closest('[data-place]');if(b)selectPlace(b.dataset.place,true);};
$('map-detail').onclick=e=>{if(e.target.closest('[data-detail-close]')){state.selectedId=null;renderFrame();}else if(e.target.closest('[data-focus]')){
  const loc=locationIndex.get(state.selectedId);
  const level=drillLevel(loc);
  if(level){
    state.country=loc.country;
    state.level=level;
    state.selectedId=null;
    render();
  }
  focusMap($('map'),loc);
}};
function selectedTrendContext(topicId, selectedSource) {
  const replay = state.view === 'replay';
  const source = selectedSource || (replay ? state.source : 'both');
  const selected = replay ? locationIndex.get(state.selectedId) : state.view === 'live' ? liveController.selectedPlace() : null;
  const country = selected?.country || (replay && state.country !== 'all' ? state.country : null);
  const topic = reportIndex.topics.get(topicId || (replay ? state.topicId : null));
  let place = selected;
  if (source === 'x' && topic && selected) {
    place = replay ? xRankingPlace(selected,locationIndex.get('x-'+country.toLowerCase())) : liveController.selectedRankingPlace(source);
  }
  const archiveEnd = !isSample() && state.data.archive?.end ? Date.parse(state.data.archive.end) : NaN;
  const asOf = replay ? state.now : isSample() ? Date.parse(SAMPLE.end) : (Number.isFinite(archiveEnd) ? archiveEnd : Date.now());
  return trendContext({
    mode:replay ? 'replay' : 'live', source,
    topic, place, postPlace:selected, country, asOf, latestFeeds:state.data.latestFeeds, rank:replay && rankById.get(place?.id),
    savedOnly:!isSample() && Boolean(state.data.archive?.frozen)
  });
}
function openAsk(topicId, source, question) {
  pause();
  closeMenus();
  ask.open(selectedTrendContext(topicId,source),isSample(),question);
}
function openAskReplay(citation) {
  if (!reportIndex.topics.has(citation.topicId)) return;
  ask.close();
  replayTopic(citation.topicId);
  if (citation.source === 'google' || citation.source === 'x') switchSource(citation.source);
  const at = Date.parse(citation.time);
  if (Number.isFinite(at)) seekReplay(at);
  const feedId = citation.source === 'x' && ['CA', 'US'].includes(citation.placeId)
    ? 'x-'+citation.placeId.toLowerCase() : citation.placeId;
  if (feedId && placeIds.has(feedId)) selectPlace(feedId, true);
}
$('ask-launch').onclick=()=>openAsk();
$('feature-wrap').addEventListener('click', event => {
  if (event.target.closest('[data-ask-story]')) openAsk(state.topicId,state.source,'Why is this trending?');
});
ask=mountAsk({onReplay:openAskReplay});
liveController=mountLive($('live-view'),{data:state.data,onReplay:id=>replayTopic(id),onPosts:viewPosts,
  onAsk:(id,source)=>openAsk(id,source,'Why is this trending?')});
news=mountNews({readApi,onReplay:replayTopic,onSeek:seekReplay,onOpen:()=>setView('news'),
  onLoad:()=>{if(state.view==='news')updateNews();else if(state.view==='replay'){renderFrame();if(state.playing)startClock();}}});
render();
if(!offlineFile)setMode('live');
