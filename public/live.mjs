import {icon} from './icons.mjs';
import {renderMap, zoomMap, resetMap} from './map.mjs';
import {buildPlaceIndex} from './places.mjs';
import {cityInterestUrl,cityInterestSuggestions} from './explore.mjs';
import {xRankingPlace} from './trend-context.mjs';
import {postAreaLabel} from './x-post-display.mjs';

const types = {country:'Country', province:'Province', territory:'Territory', state:'State', district:'District', metro:'U.S. metro', city:'City'};
const sources = {google:'Google Trends', x:'X Trends'};
const timeFormat = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto', hour:'numeric', minute:'2-digit'});
const dateFormat = new Intl.DateTimeFormat('en-US', {timeZone:'America/Toronto', month:'short', day:'numeric', year:'numeric'});
const text = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isLocal = place => place.kind === 'city' || place.kind === 'metro';
const fullTime = time => dateFormat.format(new Date(time)) + ' · ' + timeFormat.format(new Date(time)) + ' ET';
const fold = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

// Miniature silhouettes from the bundled Natural Earth map.
const silhouettes = {
  US:'M55 11l3-2 1-3h2l1 3-2 3v2l1 1-4 2v4l-2 3 1 2-4 5 3 8-1 2-5-6-3 1-4-1-2 2-5-1-4 4v2l-5-5-2 1-4-4h-6l-4-3H7l-3-4-2-5 1-4-1-4 3-8 1 2V5l15 3h12l7 1 7 3v6l4-3v-1z',
  CA:'M6 26l-1-5-3-2 3-8 4 2 3-1 1 2 10 4 1-2 5 1 1-3 4 3 3-2v2l-3 1-2 3-2 5 2 2 7 1 3 4-1-4 2-2-2-2v-4h5l1 3 2-1v-2l4 4 3-1-2 2 4 0-2 3-5 2-1 4-4 6-5 3v-4l-5-3-16-1-11-1-1-3-2-1 1-3z M33 13l3-2 3 1 3-1 3 2 3 1v2l-4 0 4 2-4 1-4-2-3-3-3 1z M19 12l3 0 2 1 2 2-6 1-3-2z M34 8l7-3 3-1-6 5-5 1z M52 34l3-2-1 3 3 0-3 3-2-2-5 3z M58 28l4 0-2 4-2-1z M17 11l2 1-4 1z M26 12l3 2-4 0z M33 10l4 0-7 2z'
};
function countryIcon(id) {
  return '<svg viewBox="0 0 64 48" fill="currentColor" aria-hidden="true"><path d="'+silhouettes[id]+'"/></svg>';
}
function placeLink(place) {
  return '<button type="button" class="place-link" data-open-place="'+text(place.id)+'">'+text(place.name)+icon('right',13)+'</button>';
}
function placeRow(place) {
  const provider = Object.keys(place.feeds).map(s => {
    if (s==='google') return 'Google';
    if (place.feeds.x.directoryStatus==='unsupported') return 'X unavailable';
    if (place.feeds.x.directoryStatus==='unverified') return 'X · Unverified';
    return 'X';
  }).join(' + ');
  return '<button type="button" class="place-row" data-open-place="'+text(place.id)+'">'
    +'<span class="place-icon '+text(place.kind)+'">'+icon(isLocal(place)?'pin':'layers',17)+'</span>'
    +'<span class="place-name"><b>'+text(place.name)+'</b><small>'+text(types[place.kind])+' · '+text(provider)+'</small></span>'+icon('right',16)+'</button>';
}

export function mountLive(container, {data, onReplay, onPosts, onAsk}) {
  let index, snapshots, health, displayedStates, selectedId = null, viaParent = null, query = '';
  const expanded = new Set();
  const interestTerms = new Map();
  container.innerHTML = '<div class="live-layout">'
    +'<section class="card live-map-card"><div class="map-head"><h2><span class="heading-icon">'+icon('map',19)+'</span>Coverage map</h2><span class="live-map-scope" id="live-scope"></span></div>'
    +'<div class="map-stage"><svg class="radar-map" id="live-map" role="group" aria-label="Browse Canadian and United States trend feeds"></svg>'
    +'<div id="live-map-loading" class="map-loading" role="status" hidden></div>'
    +'<div class="map-tools"><button data-live-zoom="in" aria-label="Zoom live map in">'+icon('plus')+'</button><button data-live-zoom="out" aria-label="Zoom live map out">'+icon('minus')+'</button><button data-live-zoom="reset" aria-label="Fit selected place">'+icon('fit')+'</button></div></div>'
    +'<div class="map-legend" id="live-map-legend"></div></section><aside class="card live-directory" id="live-directory" tabindex="-1" aria-label="Place directory"></aside>'
    +'<section id="live-feeds" class="live-feeds" aria-label="Latest trends"></section></div>';
  const map = container.querySelector('#live-map');
  const directory = container.querySelector('#live-directory');
  const feeds = container.querySelector('#live-feeds');
  const current = () => index.byId.get(selectedId);
  const rankingPlace = (place, source) => source === 'x' ? xRankingPlace(place,index.byId.get(place?.country)) : place;
  const parentOf = place => index.byId.get(viaParent) || index.byId.get(place.parentId);
  const snapshot = (place, source) => snapshots.get(source+'|'+place.feeds[source]?.id);

  function refreshIndex(nextData) {
    data = nextData;
    index = buildPlaceIndex(data.locations);
    snapshots = new Map((data.latestFeeds || []).map(feed=>[feed.source+'|'+feed.locationId,feed]));
    health = new Map((data.availability || []).map(feed=>[feed.source+'|'+feed.locationId,feed]));
    displayedStates = [data.status?.google?.state,data.status?.x?.state];
    if (!index.byId.has(selectedId)) selectedId = null;
  }
  function sourceState(place, source) {
    const loc = place.feeds[source];
    const latest = snapshot(place,source);
    const status = data.status?.[source];
    const attempt = health.get(source+'|'+loc?.id);
    if (data.mode === 'sample') return latest ? '' : 'No sample snapshot for this feed.';
    if (attempt?.state==='error') return latest ? 'The latest poll failed. Showing the last successful snapshot.' : 'The latest poll failed. No successful snapshot is available.';
    if (loc?.directoryStatus==='unsupported') return 'X lists no dedicated trend feed for this place.';
    if (status?.state==='off') return (source==='x'?'Paid X collection is off.':'Google collection is off.') + (latest?' Showing the saved snapshot.':'');
    if (source==='x' && status?.state==='needs-key') return 'X collection needs a server-side bearer token.';
    if (source==='x' && loc?.directoryStatus==='unverified') return 'Awaiting confirmation from the X location directory.';
    if (!latest && status?.state==='error') return 'Collection failed. Open Feed status for details.';
    return latest ? '' : 'Waiting for the first successful snapshot.';
  }
  function countryCard(place) {
    const preview = Object.keys(sources).map(source=>{
      const feed = snapshot(place,source);
      const title = feed?.rows[0]?.title || (feed ? 'No topics listed' : 'No snapshot');
      const stamp = feed ? '<time datetime="'+text(feed.time)+'" title="'+text(fullTime(feed.time))+'">'+text(timeFormat.format(new Date(feed.time)))+'</time>' : '';
      return '<span class="country-top-topic" title="'+text(sources[source]+' · '+title)+'"><span class="preview-source" aria-label="'+sources[source]+'">'+icon(source,13)+'</span><span class="preview-title">'+text(title)+'</span>'+stamp+'</span>';
    }).join('');
    return '<button type="button" class="place-row country-row" data-country="'+place.id+'" data-open-place="'+place.id+'">'
      +'<span class="country-identity"><span class="place-icon">'+countryIcon(place.id)+'</span><span class="place-name"><b>'+text(place.name)+'</b></span>'+icon('right',16)+'</span>'
      +'<span class="country-preview">'+preview+'</span></button>';
  }
  function breadcrumb(place) {
    const chain=[index.byId.get(place.country)];
    if (isLocal(place) && parentOf(place)?.kind!=='country') chain.push(parentOf(place));
    if (!chain.some(p=>p?.id===place.id)) chain.push(place);
    const crumb = p => p.id===place.id?'<span aria-current="location">'+text(p.name)+'</span>':'<button data-open-place="'+text(p.id)+'">'+text(p.name)+'</button>';
    return '<nav class="live-breadcrumb" aria-label="Place path"><button data-open-place="all">Countries</button>'
      +chain.filter(Boolean).map(p=>icon('right',12)+crumb(p)).join('')+'</nav>';
  }
  function listEntries(place) {
    let children = isLocal(place) ? index.childrenOf(parentOf(place)?.id).filter(p=>p.id!==place.id) : index.childrenOf(place.id);
    if (query) {
      if (place.kind==='country') children=index.places.filter(p=>p.country===place.country && p.id!==place.id);
      const term = fold(query);
      children = children.filter(p=>fold(p.name).includes(term));
    }
    if (!children.length) {
      const message = query ? 'No matching places.' : isLocal(place) ? 'No other local feeds are listed here.' : 'No local feeds are listed for this region.';
      return '<p class="empty">'+message+'</p>';
    }
    const grouped = new Map();
    for (const child of children) {
      const group = isLocal(place) ? 'Other local feeds' : child.kind==='city' ? 'X cities' : child.kind==='metro' ? 'Google metros' : child.country==='CA'?'Provinces & territories':'States & D.C.';
      if(!grouped.has(group)) grouped.set(group,[]);
      grouped.get(group).push(child);
    }
    return [...grouped].map(([name,group])=>'<div class="place-group">'+text(name)+'</div>'+group.map(placeRow).join('')).join('');
  }
  function renderDirectory(place) {
    if (!place) {
      directory.innerHTML='<div class="card-head"><h2>Country feeds</h2>'+icon('globe',18)+'</div>'
        +'<p class="live-directory-intro">Choose a country to browse its feeds.</p>'
        +'<div class="live-country-list">'+['CA','US'].map(id=>index.byId.get(id)).filter(Boolean).map(countryCard).join('')+'</div>'
        +'<div class="live-coverage-notes"><h3>Feed coverage</h3>'
        +'<div class="coverage-source"><span class="provider-mark">'+icon('google',17)+'</span><div><b>Google Trends</b><small>Countries, regions &amp; U.S. metros</small></div><small>15 min</small></div>'
        +'<div class="coverage-source"><span class="provider-mark">'+icon('x',17)+'</span><div><b>X Trends</b><small>Countries &amp; supported cities</small></div><small>1 hour</small></div></div>';
      return;
    }
    const showSearch = place.kind==='country' || index.childrenOf(place.id).length>7;
    directory.innerHTML='<div class="card-head"><h2>Place directory</h2>'+icon('globe',18)+'</div>'+breadcrumb(place)
      +'<div class="live-place-heading"><h3>'+text(place.name)+'</h3><p>'+text(types[place.kind])+'</p></div>'
      +(showSearch?'<label class="live-dir-search">'+icon('search',15)+'<input type="search" id="live-place-search" aria-label="Find a place within '+text(place.name)+'" placeholder="Find a place…" value="'+text(query)+'"></label>':'')
      +'<div id="live-place-list" class="place-list">'+listEntries(place)+'</div>';
  }
  function uncovered(place, source) {
    let alternatives=[], explanation, cityLookup='';
    if (source==='x') {
      const area=isLocal(place)?parentOf(place):place;
      alternatives=index.childrenOf(area?.id).filter(p=>p.kind==='city' && p.feeds.x?.directoryStatus!=='unsupported');
      if (alternatives.length) explanation='Choose a city in '+area.name+' to see its X feed and collection status.';
      else {
        const country=index.byId.get(place.country);
        explanation='X covers this country and selected cities. Open the national feed for country-wide trends.';
        if(country && place.id!==country.id) alternatives=[country];
      }
    } else {
      const area=parentOf(place) || index.byId.get(place.country);
      explanation=area?'Google publishes a separate '+(types[area.kind] || 'regional').toLowerCase()+' feed for '+area.name+'.':'Google publishes country, regional and U.S. metro feeds.';
      if (area?.id!==place.id && area?.feeds.google) alternatives=[area];
      if (place.kind==='city' && place.country==='CA' && area?.feeds.google) {
        const suggestions=cityInterestSuggestions(snapshot(area,'google')?.rows || [], snapshot(place,'x')?.rows || [], data.topics || []);
        const labels={google:area.name+' · Google',x:place.name+' · X',both:area.name+' · Google / '+place.name+' · X'};
        const term=interestTerms.get(place.id) ?? suggestions[0]?.term ?? '';
        const url=cityInterestUrl(area.id,term);
        cityLookup='<section class="city-interest" aria-label="City search interest"><h4>City search interest</h4>'
          +'<p>Compare a search term across '+text(area.name)+' over the past 7 days. In Google Explore, choose <b>City</b> and look for '+text(place.name)+'.</p>'
          +'<label for="city-interest-term">Search term<input class="city-interest-query" type="text" id="city-interest-term" maxlength="200" list="city-interest-options" value="'+text(term)+'" placeholder="Enter a topic"></label>'
          +'<datalist id="city-interest-options">'+suggestions.map(({term,origin})=>'<option value="'+text(term)+'" label="'+text(labels[origin])+'"></option>').join('')+'</datalist>'
          +'<a class="place-link city-interest-open" id="city-interest-link" target="_blank" rel="noopener noreferrer" '+(url?'href="'+text(url)+'"':'aria-disabled="true"')+'>Open Google Explore <span aria-hidden="true">↗</span></a>'
          +'<small>Opens online. City results depend on search volume.</small></section>';
      }
    }
    return '<div class="feed-note"><b>No '+(source==='x'?'X':'Google')+' feed at this level</b><p>'+text(explanation)+'</p></div>'
      +(alternatives.length?'<div class="feed-links">'+alternatives.map(placeLink).join('')+'</div>':'')+cityLookup;
  }
  function trendRow(row, source) {
    const id=text(row.topicId), name=text(row.title);
    const action=source==='x'?'data-post-topic':'data-replay-topic';
    const verb=source==='x'?'Open posts for ':'Replay ';
    return '<li class="trend-row"><span class="trend-rank">'+text(row.rank)+'</span>'
      +'<button class="trend-title" '+action+'="'+id+'" data-source="'+source+'" title="'+verb+name+'">'+name+'</button>'
      +'<button type="button" class="trend-ask" data-ask-topic="'+id+'" data-source="'+source+'" title="Why is this trending?" aria-label="Why is '+name+' trending?">Why?</button>'
      +'<button class="trend-replay" data-replay-topic="'+id+'" data-source="'+source+'" title="Replay '+name+'" aria-label="Replay '+name+'">'+icon('play',13)+'</button></li>';
  }
  function feedCard(selected, source) {
    const place=rankingPlace(selected,source);
    const scope=place!==selected ? place.name+' ranking · Posts tagged in '+postAreaLabel(selected.name) :
      place.feeds[source] ? place.name+' · '+types[place.kind] : source==='x'?'City-level coverage':'Regional coverage';
    const heading='<div class="feed-head"><span class="provider-mark">'+icon(source,20)+'</span><div><h3>'+sources[source]+'</h3><span class="feed-scope">'+text(scope)+'</span></div></div>';
    let body;
    if (!place.feeds[source]) body=uncovered(place,source);
    else {
      const feed=snapshot(place,source), stateNote=sourceState(place,source);
      body=feed?'<div class="feed-time">'+icon('clock',13)+'<time datetime="'+text(feed.time)+'">'+text(fullTime(feed.time))+'</time></div>':'';
      if(stateNote) body+='<p class="feed-note">'+text(stateNote)+'</p>';
      if(feed) {
        const open=expanded.has(source), rows=open?feed.rows:feed.rows.slice(0,8);
        body+=rows.length?'<ol class="trend-list">'+rows.map(row=>trendRow(row,source)).join('')+'</ol>':'<p class="feed-note">The latest snapshot returned zero topics.</p>';
        if(feed.rows.length>8) body+='<button class="text-btn live-expand" data-expand-source="'+source+'" aria-expanded="'+open+'">'+(open?'Show fewer topics':'Show all '+feed.rows.length+' topics')+'</button>';
      }
    }
    return '<article class="card live-feed" data-live-source="'+source+'">'+heading+body+'</article>';
  }
  function renderFeeds(place) {
    feeds.hidden=!place;
    if(!place) {feeds.replaceChildren(); return;}
    const title=rankingPlace(place,'x')===place ? 'Latest trends in ' : 'Trend feeds for ';
    feeds.innerHTML='<div class="live-results-head"><h2>'+title+text(place.name)+'</h2><span class="scope-tag">'+text(types[place.kind])+'</span></div>'
      +'<div class="live-feed-grid">'+Object.keys(sources).map(source=>feedCard(place,source)).join('')+'</div>';
  }
  function renderMapLegend(level) {
    const legend=container.querySelector('#live-map-legend');
    const zoomHint=window.matchMedia('(pointer: coarse)').matches ? 'Use + to explore regions.' : 'Scroll to explore regions.';
    const hints={
      country:'Select a country. '+zoomHint,
      region:'Select a region or zoom in for city and metro feeds.',
      local:'Select a city, metro, or region to open its feeds.'
    };
    const key=level==='local'
      ? '<div class="legend-items"><span><i class="feed-mark region"></i>Region</span><span><i class="feed-mark local"></i>U.S. metro</span><span><i class="feed-mark x-city"></i>X city</span></div>'
      : '';
    legend.dataset.detail=level;
    legend.innerHTML='<span class="live-map-key">'+icon('explore',14)+hints[level]+'</span>'+key
      +'<a class="live-directory-jump" href="#live-directory">Browse places</a>';
  }
  function renderPlaceMap(place) {
    const locations=index.places;
    const activeIds=locations.filter(p=>Object.keys(sources).some(source=>snapshot(p,source))).map(p=>p.id);
    const stage=!place?'overview':place.kind==='country'?'country':isLocal(place)?'local':'region';
    renderMap(map,{
      mode:'live', source:'both', locations, stage, view:place?.id || 'all',
      selectedId:place?.id || null, activeIds, onSelect:openPlace, onDetailChange:renderMapLegend
    });
    const scope=container.querySelector('#live-scope');
    if (place) {
      const parent=parentOf(place);
      scope.innerHTML='<button type="button" class="live-up" data-open-place="'+text(parent?.id || 'all')+'" aria-label="Back to '+text(parent?.name || 'Countries')+'">'+icon('right',13)+text(parent?.name || 'Countries')+'</button><span aria-hidden="true">/</span><span class="live-scope-name">'+text(place.name)+'</span>';
    } else scope.textContent='Canada + U.S.';

  }
  function render() {
    const place=current();
    container.querySelector('.live-layout').dataset.selected=String(Boolean(place));
    renderDirectory(place); renderFeeds(place); renderPlaceMap(place);
  }
  function openPlace(id) {
    if(id==='all'){reset();return;}
    const place=index.byId.get(id) || index.placeForFeed(id);
    if(!place)return;
    const prior=current();
    if (place.parentIds.includes(prior?.id)) viaParent=prior.id;
    else if (isLocal(place) && !place.parentIds.includes(viaParent)) viaParent=place.parentId;
    else if (!isLocal(place)) viaParent=null;
    selectedId=place.id;query='';expanded.clear();render();
    if(prior?.id===place.id)resetMap(map);
  }
  function reset() {
    selectedId=null;viaParent=null;query='';expanded.clear();render();
    resetMap(map);
  }
  function update(nextData) {
    if (data === nextData) { updateStatus(); return; }
    const oldMode=data.mode;
    const focus=document.activeElement, searching=focus?.id==='live-place-search';
    const editingInterest=focus?.id==='city-interest-term';
    const position=(searching || editingInterest)?[focus.selectionStart,focus.selectionEnd]:[0,0];
    const scroll=container.querySelector('#live-place-list')?.scrollTop || 0;
    refreshIndex(nextData);
    if(data.mode!==oldMode){interestTerms.clear();reset();return;}
    render();
    const list=container.querySelector('#live-place-list');
    if(list)list.scrollTop=scroll;
    const search=container.querySelector('#live-place-search');
    const activeInput=searching?search:editingInterest?container.querySelector('#city-interest-term'):null;
    if(activeInput){activeInput.focus({preventScroll:true});activeInput.setSelectionRange(...position);}
  }
  function updateStatus() {
    const states = [data.status?.google?.state,data.status?.x?.state];
    if (states.some((state,i)=>state!==displayedStates[i])) {
      displayedStates = states;
      renderFeeds(current());
    }
  }
  container.addEventListener('click',e=>{
    const button=e.target.closest('button');
    if(!button || !container.contains(button))return;
    const action=button.dataset;
    if(action.openPlace)openPlace(action.openPlace);
    else if(action.postTopic)onPosts(action.postTopic);
    else if(action.replayTopic)onReplay(action.replayTopic,action.source);
    else if(action.askTopic)onAsk(action.askTopic,action.source);
    else if(action.expandSource){
      const source=action.expandSource;
      if(expanded.has(source))expanded.delete(source);else expanded.add(source);
      renderFeeds(current());
    } else if(action.liveZoom==='reset')resetMap(map);
    else if(action.liveZoom)zoomMap(map,action.liveZoom==='in'?1.4:1/1.4);
  });
  container.addEventListener('input',e=>{
    if(e.target.id==='city-interest-term'){
      const place=current();
      interestTerms.set(place.id,e.target.value);
      const link=container.querySelector('#city-interest-link');
      const url=cityInterestUrl(parentOf(place)?.id,e.target.value);
      if(url){link.href=url;link.removeAttribute('aria-disabled');}
      else{link.removeAttribute('href');link.setAttribute('aria-disabled','true');}
      return;
    }
    if(e.target.id!=='live-place-search')return;
    query=e.target.value.trim();
    const list=container.querySelector('#live-place-list');
    list.innerHTML=listEntries(current());list.scrollTop=0;
  });
  refreshIndex(data);render();
  return {update,updateStatus,reset,openPlace,selectedPlace:current,selectedRankingPlace:source=>rankingPlace(current(),source)};
}
