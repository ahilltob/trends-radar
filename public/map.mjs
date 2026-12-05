import atlas from './geo/atlas.mjs';
import { rankBands, rankColor } from './rank-colors.mjs';

// An Albers equal-area map with standard parallels of 29.5° and 45.5°.
const rad = Math.PI / 180;
const n = (Math.sin(29.5 * rad) + Math.sin(45.5 * rad)) / 2;
const c = Math.cos(29.5 * rad) ** 2 + 2 * n * Math.sin(29.5 * rad);
const rho0 = Math.sqrt(c - 2 * n * Math.sin(40 * rad)) / n;
const sessions = new WeakMap();
const pathBounds = new WeakMap();
const relief = new URL('./geo/relief.webp', import.meta.url).href;
const ns = 'http://www.w3.org/2000/svg';
let nextId = 0;

function project(lon, lat) {
  const rho = Math.sqrt(c - 2 * n * Math.sin(lat * rad)) / n;
  const theta = n * rad * ((lon + 99 + 540) % 360 - 180);
  return [450 + 810 * rho * Math.sin(theta), 270 + 810 * (rho * Math.cos(theta) - rho0)];
}

function el(tag, attrs = {}, content) {
  const node = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (content !== undefined) node.textContent = content;
  return node;
}

function setAttr(node,key,value) {
  const text=String(value);
  if(node.getAttribute(key)!==text)node.setAttribute(key,text);
}

function regionBounds(path) {
  let bounds=pathBounds.get(path);
  if(!bounds){
    bounds=path.getBBox();
    if(bounds.width&&bounds.height)pathBounds.set(path,bounds);
  }
  return bounds;
}

const water = '#102735';
const localColor = {google:'#62dac4',x:'#c19cec'};
const boundary = '#839d9e';
const landLabel = '#d3ded8';
const basePlaces = [
  ['Vancouver', -123.12, 49.28], ['Calgary', -114.07, 51.04],
  ['Winnipeg', -97.14, 49.90], ['Toronto', -79.38, 43.65],
  ['Montréal', -73.57, 45.50], ['Seattle', -122.33, 47.61],
  ['San Francisco', -122.42, 37.77], ['Los Angeles', -118.24, 34.05],
  ['Denver', -104.99, 39.74], ['Dallas', -96.80, 32.78],
  ['Chicago', -87.63, 41.88], ['New York', -74.01, 40.71],
  ['Atlanta', -84.39, 33.75], ['Miami', -80.19, 25.76],
  ['Yellowknife', -114.37, 62.45]
];

function drawRankLegend(svg) {
  const scale=svg.closest('.map-card')?.querySelector('.rank-scale');
  if(!scale || scale.childElementCount)return;
  for(const band of [...rankBands].reverse()){
    const item=document.createElement('li');
    item.style.setProperty('--swatch',band.color);
    item.textContent=band.label;
    scale.append(item);
  }
}

function graticule() {
  const segments = [];
  for (let lon = -180; lon < -34; lon += 10) {
    segments.push(Array.from({length: 72}, (_, i) => project(lon, i + 12)));
  }
  for (let lat = 20; lat < 85; lat += 10) {
    segments.push(Array.from({length: 151}, (_, i) => project(-190 + i, lat)));
  }
  return segments.map(points => 'M' + points.map(p => p.map(v => v.toFixed(1)).join(',')).join('L')).join('');
}

function create(svg) {
  const uid = 'tr-atlas-' + (++nextId) + '-';
  svg.replaceChildren();
  svg.style.touchAction = 'none';
  svg.style.backgroundColor = water;
  svg.setAttribute('role','group');
  svg.setAttribute('aria-label','Map of trend observations in Canada and the United States. Use arrow keys to pan and plus or minus to zoom.');
  svg.setAttribute('tabindex','0');
  const defs = el('defs');
  const clip = el('clipPath', {id:uid+'land'});
  const boundaryCountries = atlas.countries.filter(x => x.id === 'CAN' || x.id === 'USA');
  const allLand = atlas.countries.map(x => x.d).join('');
  const land = el('path',{id:uid+'shore',d:allLand,'fill-rule':'evenodd','clip-rule':'evenodd','vector-effect':'non-scaling-stroke'});
  const shore = attrs => el('use',{href:'#'+uid+'shore','pointer-events':'none',...attrs});
  clip.append(shore({}));
  const ocean=el('linearGradient',{id:uid+'sea',x2:'.85',y2:'1'});
  ocean.append(el('stop',{offset:0,'stop-color':'#132e3d'}),el('stop',{offset:.6,'stop-color':water}),el('stop',{offset:1,'stop-color':'#0c212e'}));
  defs.append(land,clip,ocean);
  drawRankLegend(svg);
  const sheet = el('style',{},`
    .tr-map-bg { cursor: grab; }
    .tr-map-label {font-family: Inter, system-ui, sans-serif; pointer-events:none; user-select:none;}
    .tr-map-pin {cursor:pointer;outline:none;}
    .tr-map-pin:hover .tr-core, .tr-map-pin:focus-visible .tr-core {stroke:#fff8e6;stroke-width:2.5;}
    .tr-map-pin:focus-visible .tr-focus-ring {stroke:#fff8e6;stroke-width:2;}
    .tr-map-bg [data-symbol] {cursor:pointer;outline:none;}
    .tr-map-bg [data-browse="true"]:hover {fill:#b8d4cd;fill-opacity:.27;stroke:#e4eee4;}
    .tr-country-tag {cursor:pointer;pointer-events:all;}
    .tr-country-tag:hover rect {stroke:#eff8ea;fill:#253f47;}
    .tr-map-bg [data-symbol]:focus-visible {stroke:#fff6cd;stroke-width:3.2;}
    .tr-map-bg [data-symbol="region"]:hover {stroke-width:2.25;}
    .tr-map-label[data-label-for] {pointer-events:visiblePainted;cursor:pointer;}
    @keyframes tr-arrival {from{opacity:.64;transform:scale(.54)}to{opacity:0;transform:scale(1.26)}}
    .tr-map-pulse {transform-box:fill-box;transform-origin:center;animation:tr-arrival 2.7s ease-out infinite;}
    @media(prefers-reduced-motion:reduce){.tr-map-pulse {animation:none;opacity:.38;}}
  `);
  const base = el('g', {class:'tr-map-bg','stroke-linejoin':'round','stroke-linecap':'round'});
  const oceanGround=el('rect',{width:'100%',height:'100%',fill:'url(#'+uid+'sea)','pointer-events':'none'});
  const grid=el('path',{d:graticule(),fill:'none',stroke:'#7ca5ad','stroke-opacity':'.23','stroke-width':'.65','vector-effect':'non-scaling-stroke','pointer-events':'none'});
  const coastStyle={fill:'none','vector-effect':'non-scaling-stroke'};
  base.append(grid,shore({...coastStyle,stroke:'#385c68','stroke-opacity':'.40','stroke-width':7}),shore({...coastStyle,stroke:'#76939a','stroke-opacity':'.42','stroke-width':2.8}),shore({fill:'#354c50'}));
  base.append(el('image',{href:relief,x:-660,y:-580,width:1960,height:1240,'clip-path':'url(#'+uid+'land)',opacity:'.98','pointer-events':'none'}));
  const secondaryLand=atlas.countries.filter(country=>!boundaryCountries.includes(country)).map(country=>country.d).join('');
  base.append(el('path',{d:secondaryLand,fill:'#142936','fill-opacity':.62,'fill-rule':'evenodd','pointer-events':'none'}));
  // Washes sit under the provinces, states, rivers and lakes. Outlines are
  // drawn above them so both country feeds remain readable at any zoom.
  const nationalWashes=new Map();
  for(const country of boundaryCountries){
    const code=country.id==='USA'?'US':'CA';
    const geometry=el('path',{id:uid+code+'-land',d:country.d,'fill-rule':'evenodd'});
    const hatch=el('pattern',{id:uid+code+'-hatch',width:9,height:9,patternUnits:'userSpaceOnUse'});
    const stripe=el('path',{d:'M-1 1L1 -1 M0 9L9 0 M8 10L10 8',fill:'none','stroke-width':2.5});
    hatch.append(stripe);
    defs.append(geometry,hatch);
    const wash=source=>el('use',{href:'#'+uid+code+'-land','data-national-wash':source,
      'data-country':code,display:'none','pointer-events':'none','aria-hidden':'true'});
    const google=wash('google'),x=wash('x');
    base.append(google,x);
    nationalWashes.set(code,{google,x,hatch,stripe});
  }
  const bounds = new Map();
  const regionLayer = el('g');
  const observedRegionLayer = el('g');
  for (const r of atlas.regions) {
    const path = el('path',{class:'tr-map-land',d:r.d,fill:'#678990','fill-opacity':'.06','fill-rule':'evenodd',stroke:boundary,'stroke-opacity':'.49','stroke-width':'.75','vector-effect':'non-scaling-stroke'});
    path.dataset.code = r.code;
    path.dataset.paper = path.getAttribute('fill');
    regionLayer.append(path);
    bounds.set(r.code,path);
  }
  base.append(regionLayer,observedRegionLayer);
  base.append(el('path',{d:atlas.rivers,fill:'none',stroke:'#7199a2','stroke-opacity':'.50','stroke-width':'.52','vector-effect':'non-scaling-stroke','pointer-events':'none'}));
  base.append(el('path',{d:atlas.lakes,fill:water,stroke:'#92a9ae','stroke-opacity':'.65','stroke-width':'.5','fill-rule':'evenodd','vector-effect':'non-scaling-stroke','pointer-events':'none'}));
  const xBorders=new Map();
  for (const country of boundaryCountries) {
    const outline = el('path',{class:'tr-map-country',d:country.d,fill:'none',stroke:'#9eb7b4','stroke-width':'.9','stroke-opacity':'.65','vector-effect':'non-scaling-stroke','pointer-events':'none'});
    const xOutline=outline.cloneNode(false),code=country.id==='USA'?'US':'CA';
    xOutline.setAttribute('class','tr-map-x-country');
    xOutline.setAttribute('display','none');
    // The dark casing keeps an X dash visible even when both sources have
    // exactly the same colour on the same national perimeter.
    const casing=el('path',{d:country.d,fill:'none',stroke:'#162731','stroke-width':4.7,
      'stroke-dasharray':'7 5','stroke-linecap':'butt','vector-effect':'non-scaling-stroke',
      display:'none','pointer-events':'none','aria-hidden':'true'});
    nationalWashes.get(code).casing=casing;
    base.append(outline,casing,xOutline);
    bounds.set(code,outline);xBorders.set(code,xOutline);
  }
  const labels = el('g',{class:'tr-map-label'});
  const pins = el('g');
  const insets = el('g');
  const furniture=el('g',{class:'tr-map-furniture','aria-hidden':'true','pointer-events':'none'});
  svg.append(defs,sheet,oceanGround,base,labels,pins,insets,furniture);
  const s = {svg,uid,base,bounds,xBorders,nationalWashes,regionLayer,observedRegionLayer,regionState:new Map(),labels,pins,insets,furniture,options:{},locations:[],byCode:new Map(),active:new Set(),newest:new Set(),scale:1,cx:450,cy:230,view:'',interacted:false,frame:0};
  sessions.set(svg,s);
  bindEvents(s);
  s.observer = new ResizeObserver(() => {
    if(!size(s))return;
    if(!s.interacted)fit(s,s.view);
    draw(s);
  });
  s.observer.observe(svg);
  return s;
}

function size(s) {
  const box=s.svg.getBoundingClientRect();
  s.hidden=!box.width||!box.height;
  if(s.hidden && s.w)return false;
  const oldW=s.w,oldH=s.h;
  s.w = Math.max(1, box.width || 840);
  s.h = Math.max(1, box.height || 450);
  if(oldW===s.w && oldH===s.h)return false;
  s.svg.setAttribute('viewBox','0 0 '+s.w+' '+s.h);
  return true;
}
// A country click fits the entire country and exposes its subdivisions. A later
// zoom is relative to that fitted camera, so a large country works like a small one.
function fit(s,view) {
  fitCamera(s,view);
  rememberFit(s,view);
}
function overviewScale(s) {
  return Math.min(s.w/800,s.h/670);
}
// Measured in doublings from the overview. With a 100px wheel tick, the
// first three ticks still target countries; the fourth unlocks regions.
const regionDetailDepth=.86;
const localDetailDepth=1.78;
function rememberFit(s,view) {
  s.fitScale=s.scale;
  const kind=s.byId?.get(view)?.kind;
  // A tight state or city fit can zoom far beyond the local-detail cutoff.
  // Retain its physical zoom depth so a small scroll back still shows locals.
  const physicalDepth=Math.log2(s.scale/overviewScale(s));
  let minimumDepth=0;
  if(view && view!=='all'){
    if(kind==='country'||['US','CA'].includes(view))minimumDepth=(regionDetailDepth+localDetailDepth)/2;
    else if(kind==='city'||kind==='metro')minimumDepth=localDetailDepth+1.08;
    else minimumDepth=localDetailDepth+.5;
  }
  s.fitDepth=Math.max(minimumDepth,physicalDepth);
}
function fitCamera(s,view) {
  s.interacted=false;
  s.cx=458; s.cy=225;
  s.scale=Math.min(s.w/760,s.h/464);
  if (!view || view==='all') {
    if(s.live){s.cx=454;s.cy=156;s.scale=overviewScale(s);}
    return;
  }
  const location=s.byId?.get(view);
  const code=location?.kind==='country'?location.country:location?.geo ?? view;
  if (code==='US') {
    s.cx=469; s.cy=270; s.scale=Math.min(s.w/620,s.h/381);
  } else if(code==='CA') {
    s.cx=489; s.cy=-108; s.scale=Math.min(s.w/950,s.h/647);
  } else if (s.bounds.has(code)) {
    const b=regionBounds(s.bounds.get(code));
    if(b.width&&b.height) {
      s.cx=b.x+b.width/2; s.cy=b.y+b.height/2;
      s.scale=Math.min(10,s.w/(b.width*1.34+40),s.h/(b.height*1.34+40));
    }
  } else if (location) centerLocation(s,location);
}
function centerLocation(s,l) {
  [s.cx,s.cy]=project(l.lon,l.lat);
  s.scale=Math.max(Math.min(s.w/190,s.h/125),1.45);
}
function screen(s,x,y) { return [(x-s.cx)*s.scale+s.w/2,(y-s.cy)*s.scale+s.h/2]; }
function inFrame(s,x,y,margin=12) { return x>=margin && y>=margin && x<=s.w-margin && y<=s.h-margin; }
function clamp(v,lo,hi) {return Math.max(lo,Math.min(hi,v));}
function queueDraw(s) {
  if (!s.frame) s.frame=requestAnimationFrame(()=>{s.frame=0; draw(s);});
}

function bindEvents(s) {
  const svg=s.svg;
  let gesture=null,dragged=false;
  svg.addEventListener('pointerdown',e=>{
    if (e.button!==0) return;
    gesture={id:e.pointerId,x:e.clientX,y:e.clientY,cx:s.cx,cy:s.cy};
    dragged=false;
  });
  svg.addEventListener('pointermove',e=>{
    if (!gesture||gesture.id!==e.pointerId) return;
    const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;
    if (!dragged&&Math.hypot(dx,dy)<4) return;
    dragged=true;s.interacted=true;
    svg.setPointerCapture(e.pointerId);
    svg.style.cursor='grabbing';
    s.cx=clamp(gesture.cx-dx/s.scale,-620,1240);
    s.cy=clamp(gesture.cy-dy/s.scale,-520,570);
    queueDraw(s);
  });
  function end(e) {
    if(gesture?.id!==e.pointerId)return;
    gesture=null;svg.style.cursor='';
    if(svg.hasPointerCapture(e.pointerId))svg.releasePointerCapture(e.pointerId);
  }
  svg.addEventListener('pointerup',end);
  svg.addEventListener('pointercancel',end);
  svg.addEventListener('pointerleave',e=>{if(!dragged)end(e);});
  svg.addEventListener('click',e=>{
    if(dragged){dragged=false;return;}
    const node=e.target.closest('[data-location],[data-label-for]');
    const id=node?.dataset.location || node?.dataset.labelFor;
    if(id)s.options.onSelect?.(id);
  });
  svg.addEventListener('wheel',e=>{
    if(e.deltaY===0)return;
    e.preventDefault();
    const b=svg.getBoundingClientRect();
    const unit=e.deltaMode===1?16:e.deltaMode===2?b.height:1;
    // A 100-pixel wheel tick changes magnification by about 17%. Trackpad
    // deltas remain continuous; an accelerated wheel tick tops out at 27%.
    const pixels=clamp(e.deltaY*unit,-150,150);
    zoomAt(s,Math.exp(-pixels*.0016),e.clientX-b.left,e.clientY-b.top,true);
  },{passive:false});
  svg.addEventListener('dblclick',e=>{
    const b=svg.getBoundingClientRect(); zoomAt(s,1.55,e.clientX-b.left,e.clientY-b.top);
  });
  svg.addEventListener('keydown',e=>{
    if(e.key==='Enter'||e.key===' ') {
      const l=e.target.closest('[data-location]');
      if(l){e.preventDefault();s.options.onSelect?.(l.dataset.location);}
    }else if(e.key==='+'||e.key==='='){e.preventDefault();zoomMap(svg,1.4);}
    else if(e.key==='-'){e.preventDefault();zoomMap(svg,1/1.4);}
    else if(e.key==='Home'){e.preventDefault();resetMap(svg);}
    else if(e.key.startsWith('Arrow')){
      e.preventDefault();s.interacted=true;
      s.cx=clamp(s.cx+((e.key==='ArrowRight')-(e.key==='ArrowLeft'))*65/s.scale,-620,1240);
      s.cy=clamp(s.cy+((e.key==='ArrowDown')-(e.key==='ArrowUp'))*65/s.scale,-520,570);
      queueDraw(s);
    }
  });
}
function zoomAt(s,factor,x,y,defer=false) {
  if(!Number.isFinite(factor)||factor<=0)return;
  const min=Math.min(s.w/1600,s.h/1380,s.fitScale*2**(-s.fitDepth-.2));
  const next=clamp(s.scale*factor,min,14);
  if(next===s.scale)return;
  // Preserve the exact world coordinate under the pointer; crossing a detail
  // threshold never fits a different object or changes the selected sidebar feed.
  s.cx=clamp(s.cx+(x-s.w/2)*(1/s.scale-1/next),-620,1240);
  s.cy=clamp(s.cy+(y-s.h/2)*(1/s.scale-1/next),-520,570);
  s.interacted=true;s.scale=next;
  if(defer && (!s.live || detailAtScale(s)===s.detail)){
    applyCamera(s);
    queueDraw(s);
  }else draw(s);
}
export function zoomMap(svg,factor) { const s=sessions.get(svg); if(s)zoomAt(s,factor,s.w/2,s.h/2); }
export function resetMap(svg) { const s=sessions.get(svg); if(s){fit(s,s.view);draw(s,false,true);} }
export function focusMap(svg,location) {
  const s=sessions.get(svg);if(!s)return;
  const l=typeof location==='string'?s.byId.get(location):location;
  if(!l)return;
  if (l.kind==='country'||s.bounds.has(l.geo||l.id)) fit(s,l.id);
  else {centerLocation(s,l);rememberFit(s,l.id);}
  s.interacted=true;draw(s);
}

const normalize = t => String(t||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
function intersects(a,b) {return a.l<b.r&&a.r>b.l&&a.t<b.b&&a.b>b.t;}
function reserve(s,x,y,w,h,anchor='middle',force=false) {
  const l=anchor==='start'?x:anchor==='end'?x-w:x-w/2;
  const b={l:l-2,r:l+w+2,t:y-h+1,b:y+3};
  if(!force&&(b.l<2||b.r>s.w-2||b.t<1||b.b>s.h-1||s.taken.some(o=>intersects(o,b))))return false;
  s.taken.push(b);return true;
}
function label(parent,x,y,text,attrs={}) {
  const node=el('text',{class:'tr-map-label',x,y,'paint-order':'stroke fill',stroke:'#142a32','stroke-width':'2.8','stroke-opacity':'.88','stroke-linejoin':'round',fill:landLabel,'font-size':'10.5',...attrs},text);
  parent.append(node);return node;
}
function placeText(s,x,y,text,{font=11,offset=10,color=landLabel,weight=600,spacing=0,id}={}) {
  const w=text.length*(font*.55+spacing);
  const candidates=[
    [x+offset,y+3,'start'],[x-offset,y+3,'end'],
    [x,y-offset-1,'middle'],[x,y+offset+font,'middle'],
    [x+offset-1,y-offset+1,'start'],[x-offset+1,y-offset+1,'end']
  ];
  for(const [tx,ty,a] of candidates) {
    if(!reserve(s,tx,ty,w,font,a))continue;
    label(s.labels,tx,ty,text,{...(id?{'data-label-for':id}:{}),'text-anchor':a,'font-size':font,'font-weight':weight,fill:color,'letter-spacing':spacing});
    return;
  }
}
const regionalKinds = new Set(['province','territory','state','district']);
function symbolKind(l) {
  if(l.kind==='country')return 'national';
  if(regionalKinds.has(l.kind))return 'region';
  return 'local';
}
function feedSource(l) {
  return l.source || (l.kind==='city'||String(l.id).startsWith('x-')?'x':'google');
}
const snapshotClock=new Intl.DateTimeFormat('en-US',{
  timeZone:'America/Toronto',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short',
});
function observedTime(time) {
  return snapshotClock.format(new Date(time));
}
function symbolAttributes(l,kind,active,recent,selected,live=false,row) {
  const source=feedSource(l);
  const color=rankColor(row?.rank);
  let label='Open '+l.name+' '+l.kind+' trends';
  if(!live){
    const position=color?'#'+row.rank+' of '+row.total:row?.time?'Unlisted':'No saved rank';
    label=l.name+', '+(source==='x'?'X':'Google')+' '+l.kind+' feed. '+position;
    if(row?.time)label+=' at '+observedTime(row.time);
    if(row?.failedAt)label+='. Feed update failed at '+observedTime(row.failedAt);
    if(row?.firstSeenAt)label+='. First seen in this feed '+observedTime(row.firstSeenAt);
  }
  const attrs={
    'data-location':l.id,'data-symbol':kind,'data-source':source,'data-selected':selected,
    tabindex:live||active||row?.firstSeenAt||selected?'0':'-1',role:'button','aria-pressed':selected,'aria-label':label
  };
  if(live)attrs['data-browse']='true';
  else {
    attrs['data-observed']=active;attrs['data-recent']=recent;
    if(color){attrs['data-rank']=row.rank;attrs['data-rank-color']=color;}
  }
  return attrs;
}
function shapePaint(kind,color,selected,landColor,source='google') {
  if(kind==='national'){
    return {
      fill:'none',stroke:color||(selected?'#d5dfdc':'#a7bfbb'),
      'stroke-opacity':color?'1':'.67','stroke-width':color?(selected?5:4.2):selected?2.2:.84,
      'stroke-dasharray':source==='x'?'7 5':'none','stroke-linecap':'butt'
    };
  }
  return {
    fill:color||landColor,'fill-opacity':color?'.68':'.06',
    stroke:selected?'#fff6dd':color||boundary,
    'stroke-opacity':color||selected?'1':'.47','stroke-width':selected?2.9:color?1.45:.72,
    'stroke-dasharray':selected&&!color?'3 2':'none'
  };
}
const semanticAttrs=['data-location','data-source','data-symbol','data-observed','data-recent','data-browse','data-selected','data-rank','data-rank-color','tabindex','role','aria-pressed','aria-label'];
function updatePath(path,attrs) {
  for(const key of semanticAttrs)if(!(key in attrs)&&path.hasAttribute(key))path.removeAttribute(key);
  for(const [key,value] of Object.entries(attrs))setAttr(path,key,value);
  let title=path.querySelector('title');
  if(attrs['aria-label']){
    if(!title){title=el('title');path.append(title);}
    if(title.textContent!==attrs['aria-label'])title.textContent=attrs['aria-label'];
  }else title?.remove();
}
function styleGeography(s) {
  for(const [code,path] of s.bounds){
    const kind=path.classList.contains('tr-map-country')?'national':'region';
    const l=s.byCode.get(code);
    const xCountry=s.xCountries.get(code);
    const row=s.rankById.get(l?.id),color=s.live?null:rankColor(row?.rank);
    const active=Boolean(color),recent=active&&s.newest.has(l.id);
    const selected=Boolean(l&&l.id===s.options.selectedId);
    if(kind==='region'){
      const prev=s.regionState.get(code);
      const mode=s.live?(s.overview?'country':'browse'):'replay';
      if(prev && prev.l===l && prev.mode===mode && prev.recent===recent && prev.selected===selected && prev.row?.rank===row?.rank && sameRankDetails(prev.row,row))continue;
      s.regionState.set(code,{l,mode,recent,selected,row});
    }
    const attrs=shapePaint(kind,color,selected,path.dataset.paper);
    const browsable=s.live&&l&&(s.overview?kind==='national':kind==='region');
    const showFeed=l&&(!s.live||browsable);
    if(s.live && browsable){
      const overview=s.overview;
      Object.assign(attrs,{
        fill:overview?(code==='CA'?'#6db3a5':'#8ca6a7'):selected?'#e9aa5d':'#829e9f',
        'fill-opacity':overview?'.11':selected?'.52':'.06',
        stroke:overview?'#b1c9c4':selected?'#f6c893':boundary,
        'stroke-opacity':overview?'.78':selected?'1':'.66',
        'stroke-width':overview?1.15:selected?1.9:.75,'stroke-dasharray':'none'
      });
    }
    attrs['pointer-events']=showFeed?(s.live||kind==='region'?'visiblePainted':'visibleStroke'):'none';
    if(showFeed)Object.assign(attrs,symbolAttributes(l,kind,active,recent,selected,s.live,row));
    updatePath(path,attrs);
    if(kind==='region'){
      const layer=active||selected?s.observedRegionLayer:s.regionLayer;
      if(path.parentNode!==layer)layer.append(path);
    }else{
      const xPath=s.xBorders.get(code);
      const xRow=s.rankById.get(xCountry?.id),xColor=s.live?null:rankColor(xRow?.rank);
      const xActive=Boolean(xColor),xSelected=Boolean(xCountry&&xCountry.id===s.options.selectedId);
      const wash=s.nationalWashes.get(code);
      setAttr(wash.google,'display',color?'inline':'none');
      if(color){setAttr(wash.google,'fill',color);setAttr(wash.google,'fill-opacity','.21');}
      setAttr(wash.x,'display',xColor?'inline':'none');
      setAttr(wash.casing,'display',color&&xColor?'inline':'none');
      if(color&&xColor)setAttr(path,'stroke-width',selected?6.9:6.1);
      if(xColor){
        setAttr(wash.stripe,'stroke',xColor);
        setAttr(wash.x,'fill',color?'url(#'+s.uid+code+'-hatch)':xColor);
        setAttr(wash.x,'fill-opacity',color?'.48':'.21');
      }
      if(!s.live&&xCountry){
        const newX=xActive&&s.newest.has(xCountry.id);
        const xAttrs={...shapePaint('national',xColor,xSelected,null,'x'),
          ...symbolAttributes(xCountry,'national',xActive,newX,xSelected,false,xRow),
          display:xActive||xSelected?'inline':'none','pointer-events':'visibleStroke'};
        if(color&&xColor)xAttrs['stroke-width']=xSelected?3.6:2.8;
        updatePath(xPath,xAttrs);
      }else updatePath(xPath,{display:'none','pointer-events':'none'});
    }
  }
}
function marker(s,l,x,y,active,recent,selected,parent=s.pins) {
  const source=feedSource(l),row=s.rankById.get(l.id);
  const color=s.live?localColor[source]:rankColor(row?.rank);
  const attrs=symbolAttributes(l,'local',active,recent,selected,s.live,row);
  const pin=el('g',{class:'tr-map-pin',transform:'translate('+x+' '+y+')',...attrs});
  pin.append(el('title',{},attrs['aria-label']));
  if(recent&&!s.live&&color){
    pin.append(el('circle',{class:'tr-local-halo',r:12,fill:color,'fill-opacity':.14}));
    pin.append(el('circle',{class:'tr-map-pulse',r:13,fill:'none',stroke:color,'stroke-width':1.5}));
  }
  const visible=Boolean(color), radius=visible?(recent||selected?6.2:5.5):2.6;
  const paint={class:'tr-core',fill:visible?color:'#687e83',stroke:visible?'#10232b':'#354b54','stroke-width':visible?1.5:1};
  if(source==='x'){
    const r=radius*1.22;
    pin.append(el('path',{...paint,d:'M0 '+(-r)+'L'+r+' 0 0 '+r+' '+(-r)+' 0Z'}));
  }else pin.append(el('circle',{...paint,r:radius}));
  if(selected)pin.append(el('circle',{r:10.7,fill:'none',stroke:'#ecf9ef','stroke-width':1.45,'stroke-dasharray':'2 2'}));
  pin.append(el('circle',{class:'tr-focus-ring',r:visible?8:5,fill:'transparent'}));
  parent.append(pin);
}
function mapTitle(s,name,lon,lat,size,spacing,style={}) {
  const [x,y]=screen(s,...project(lon,lat));
  if(!inFrame(s,x,y,4))return;
  const w=name.length*(size*.62+spacing);
  if(!reserve(s,x,y,w,size,'middle'))return;
  label(s.labels,x,y,name,{'text-anchor':'middle','font-size':size,'letter-spacing':spacing,'font-weight':650,fill:'#bed0cb',stroke:'none',...style});
}
function insetCode(l) {
  const code=l.geo||l.id;
  if(code==='US-AK'||code==='US-HI')return code;
  if(symbolKind(l)!=='local'||l.country!=='US')return null;
  if(l.lat>=50 && (l.lon < -129 || l.lon>170))return 'US-AK';
  if(l.lat>=18 && l.lat<24 && l.lon<-150)return 'US-HI';
  return null;
}
function drawInsets(s) {
  s.insets.replaceChildren();
  if(!['all','US'].includes(s.view)||s.interacted)return;
  if (s.live && s.detail==='country') return;
  const outlying=s.locations.filter(l=>(s.live||s.active.has(l.id))&&insetCode(l)&&(!s.live||s.detail==='local'||symbolKind(l)==='region'));
  const nationals=s.live?[]:[s.byCode.get('US'),s.xCountries.get('US')].filter(l=>l&&s.active.has(l.id));
  const codes=[...new Set([...outlying.map(insetCode),...(nationals.length?['US-AK','US-HI']:[])])];
  for(const [i,code] of codes.entries()) {
    const region=s.bounds.get(code);
    const b=regionBounds(region),x=12+i*88,y=s.h-60,w=81,h=53;
    const scale=Math.min((w-8)/b.width,(h-9)/b.height);
    const dx=x+(w-b.width*scale)/2-b.x*scale,dy=y+(h-b.height*scale)/2-b.y*scale;
    const group=el('g',{'data-inset':code});
    group.append(el('rect',{x,y,width:w,height:h,rx:4,fill:'#112b37',stroke:'#779396','stroke-width':'.75'}));
    const surface=region.cloneNode(true);
    surface.removeAttribute('data-code');
    surface.setAttribute('transform','translate('+dx+' '+dy+') scale('+scale+')');
    if(!surface.hasAttribute('data-rank')&&surface.dataset.observed!=='true'){
      const wash=nationals.length?rankColor(s.rankById.get(nationals[0].id)?.rank):null;
      surface.setAttribute('fill',wash||'#496367');surface.setAttribute('fill-opacity',wash?'.30':'1');
    }
    group.append(surface);
    for(const national of nationals){
      const newHere=s.newest.has(national.id),selected=s.options.selectedId===national.id;
      const row=s.rankById.get(national.id),source=feedSource(national);
      const outline={d:region.getAttribute('d'),transform:surface.getAttribute('transform'),'vector-effect':'non-scaling-stroke'};
      const overlap=nationals.length>1&&source==='x';
      if(overlap)group.append(el('path',{...outline,fill:'none',stroke:'#162731','stroke-width':2.5,
        'stroke-dasharray':'4 3','pointer-events':'none','aria-hidden':'true'}));
      const attrs=symbolAttributes(national,'national',true,newHere,selected,false,row);
      const nationalPath=el('path',{...outline,...shapePaint('national',rankColor(row?.rank),selected,null,source),...attrs,
        'stroke-dasharray':source==='x'?'4 3':'none','stroke-width':overlap?1.4:nationals.length>1?3.4:2.5,
        'pointer-events':'visibleStroke',tabindex:'-1'});
      nationalPath.append(el('title',{},attrs['aria-label']));
      group.append(nationalPath);
    }
    for(const l of outlying.filter(l=>insetCode(l)===code&&symbolKind(l)==='local')){
      const [px,py]=project(l.lon,l.lat);
      marker(s,l,dx+px*scale,dy+py*scale,true,s.newest.has(l.id),l.id===s.options.selectedId,group);
    }
    label(group,x+4,y+11,code.slice(3),{'font-size':'9','font-weight':700});
    s.insets.append(group);
  }
}
function areaText(s,p,text,font) {
  const country=p.l.kind==='country';
  const color=country||p.active?'#f1f6ee':landLabel;
  const spacing=country?.9:0;
  const width=text.length*(font*.55+spacing);
  for(const off of country?[3,-15,21,-33]:[3,-9,15]){
    if(!reserve(s,p.x,p.y+off,width,font,'middle'))continue;
    label(s.labels,p.x,p.y+off,text,{'data-label-for':p.l.id,'text-anchor':'middle','font-size':font,
      'font-weight':p.recent||country?700:620,'letter-spacing':spacing,fill:color});
    break;
  }
}
function countryTag(s,p) {
  const name=p.l.name, width=name.length*7.6+43;
  const group=el('g',{class:'tr-country-tag','data-label-for':p.l.id,transform:'translate('+p.x+' '+p.y+')','aria-hidden':'true'});
  group.append(el('rect',{x:-width/2,y:-14,width,height:28,rx:4,fill:'#112730','fill-opacity':.91,stroke:'#a5c0b9','stroke-width':.88}));
  const sight=el('g',{transform:'translate('+(-width/2+12)+' 0)',fill:'none',stroke:'#adc9bd','stroke-width':1});
  sight.append(el('circle',{r:3.4}),el('path',{d:'M0-5.4v2M0 3.4v2M-5.4 0h2M3.4 0h2'}));
  group.append(sight);
  group.append(el('text',{x:-width/2+23,y:4.3,'font-family':'Inter,system-ui,sans-serif','font-size':12.7,'letter-spacing':'.16','font-weight':630,fill:'#f1f6ea'},name));
  group.append(el('path',{d:'M'+(width/2-12)+' -3l3 3 -3 3',stroke:'#b9cfc4',fill:'none','stroke-width':1.35}));
  s.labels.append(group);
  reserve(s,p.x,p.y+12,width,28,'middle',true);
}
function separateLocalPairs(s,points) {
  const metros=points.filter(p=>p.l.kind==='metro');
  for(const city of points.filter(p=>p.l.kind==='city')){
    let nearest=null,distance=12;
    for(const m of metros){
      if(m.split||city.l.country!==m.l.country||Math.abs(city.l.lon-m.l.lon)>1||Math.abs(city.l.lat-m.l.lat)>.8)continue;
      const d=Math.hypot(city.x-m.x,city.y-m.y);
      if(d<distance){nearest=m;distance=d;}
    }
    if(!nearest)continue;
    nearest.split=true;
    for(const [p,offset] of [[nearest,-8],[city,8]]){
      const fromX=p.x;
      p.x+=offset;
      const color=s.live?localColor[feedSource(p.l)]:rankColor(s.rankById.get(p.l.id)?.rank);
      s.pins.append(el('line',{x1:fromX,y1:p.y,x2:p.x,y2:p.y,stroke:color||boundary,'stroke-width':1.5,'pointer-events':'none'}));
    }
  }
}
function applyCamera(s) {
  const tx=s.w/2-s.cx*s.scale,ty=s.h/2-s.cy*s.scale;
  setAttr(s.base,'transform','translate('+tx+' '+ty+') scale('+s.scale+')');
  setAttr(s.svg,'data-scale',s.scale);
  for(const wash of s.nationalWashes.values())setAttr(wash.hatch,'patternTransform','scale('+(1/s.scale)+')');
}

// Convert an Albers position back to spherical coordinates for the local
// distance scale. The north arrow follows the meridian through the view centre.
function unproject(x,y) {
  const east=(x-450)/810, north=(y-270)/810+rho0;
  const sinLat=(c-(east*east+north*north)*n*n)/(2*n);
  if(Math.abs(sinLat)>1)return null;
  const theta=Math.atan2(east,north);
  return {lat:Math.asin(sinLat),lon:theta/n-99*rad,theta};
}
function drawFurniture(s) {
  const group=s.furniture;
  const layout=[s.w,s.h,s.scale,s.cx,s.cy,s.insets.childElementCount].join('/');
  if(s.furnitureLayout===layout)return;
  s.furnitureLayout=layout;
  group.replaceChildren();
  const center=unproject(s.cx,s.cy);
  if(!center)return;
  const compact=s.w<500, compassX=s.w-(compact?23:27),compassY=compact?26:30;
  const north=el('g',{transform:'translate('+compassX+' '+compassY+')'});
  const compass=el('g',{transform:'rotate('+(-center.theta/rad)+')'});
  compass.append(el('path',{d:'M0 -8 4.5 6 0 3.4 -4.5 6Z',fill:'#17323b',stroke:'#cadbd5','stroke-width':.8}),el('path',{d:'M0 -8v11.4L-4.5 6Z',fill:'#d3e3da'}));
  north.append(compass);
  const angle=-center.theta;
  label(north,Math.sin(angle)*16,-Math.cos(angle)*16+2,'N',{'text-anchor':'middle','font-size':8.5,'font-weight':650,fill:'#cfdfd8'});
  group.append(north);
  const x=14+88*s.insets.childElementCount,y=s.h-13;
  if(x+93>s.w-63)return;
  const mapX=s.cx+(x-s.w/2)/s.scale,mapY=s.cy+(y-s.h/2)/s.scale;
  const here=unproject(mapX,mapY),next=unproject(mapX+1/s.scale,mapY);
  if(!here||!next)return;
  const hav=Math.sin((next.lat-here.lat)/2)**2+Math.cos(here.lat)*Math.cos(next.lat)*Math.sin((next.lon-here.lon)/2)**2;
  const kmPerPixel=12742*Math.asin(Math.min(1,Math.sqrt(hav)));
  if(!kmPerPixel)return;
  const maxKm=kmPerPixel*(compact?63:82),unit=10**Math.floor(Math.log10(maxKm));
  const km=(maxKm>=5*unit?5:maxKm>=2*unit?2:1)*unit;
  const width=km/kmPerPixel;
  label(group,x,y-5,km.toLocaleString('en-CA')+' km',{'text-anchor':'start','font-size':9.3,'font-weight':550,fill:'#c8d9d4'});
  group.append(el('path',{d:'M'+x+' '+(y-2.5)+'v2.5h'+width+'v-2.5',stroke:'#c8d9d4','stroke-width':1,fill:'none'}));
}
function detailAtScale(s) {
  const depth=s.fitDepth+Math.log2(s.scale/s.fitScale);
  return depth<regionDetailDepth?'country':depth<localDetailDepth?'region':'local';
}
function reflectDetail(s,refresh=false,notify=false) {
  if(!s.live){
    delete s.svg.dataset.detail;s.overview=false;s.detail=null;
    if(refresh)styleGeography(s);
    return;
  }
  const detail=detailAtScale(s);
  const changed=detail!==s.detail;
  s.detail=detail;s.svg.dataset.detail=detail;s.overview=detail==='country';
  if(changed||refresh)styleGeography(s);
  if(changed||notify)s.options.onDetailChange?.(detail);
}
function draw(s,refresh=false,notify=false) {
  applyCamera(s);
  reflectDetail(s,refresh,notify);
  s.labels.replaceChildren();s.pins.replaceChildren();
  s.taken=[{l:s.w-46,r:s.w,t:0,b:48},{l:0,r:99,t:s.h-33,b:s.h}];
  const visible=s.locations.filter(l=>Number.isFinite(l.lon)&&Number.isFinite(l.lat)).map(l=>{
    const [x,y]=screen(s,...project(l.lon,l.lat));
    const active=s.active.has(l.id);
    return {l,x,y,kind:symbolKind(l),active,recent:!s.live&&active&&s.newest.has(l.id),selected:s.options.selectedId===l.id};
  }).filter(p=>inFrame(s,p.x,p.y,2));
  const livePoints=visible.filter(p=>{
    if(s.detail==='country')return p.kind==='national'&&feedSource(p.l)==='google';
    if(s.detail==='region')return p.kind==='region';
    return p.kind!=='national';
  });
  const signalList=s.live?livePoints:visible.filter(p=>p.active||p.selected);
  const inactive=s.live?[]:visible.filter(p=>!p.active&&!p.selected);
  if(s.options.source==='both'&&!s.overview)separateLocalPairs(s,signalList);
  for(const p of signalList.filter(p=>p.kind==='local'))s.taken.push({l:p.x-5,r:p.x+5,t:p.y-5,b:p.y+5});
  const alpha=s.w<400?10:11;
  const sorted=[...signalList].sort((a,b)=>Number(b.selected)-Number(a.selected)||
    Number(!s.live&&b.kind==='national')-Number(!s.live&&a.kind==='national')||Number(b.recent)-Number(a.recent)||
    (s.live?Number(b.kind==='region')-Number(a.kind==='region'):Number(b.kind==='local')-Number(a.kind==='local'))||
    Number(feedSource(b.l)==='x')-Number(feedSource(a.l)==='x'));
  for(const p of sorted) {
    if(s.live&&p.kind==='national'){countryTag(s,p);continue;}
    if(p.kind==='local'){
      if(s.live&&p.l.kind==='metro'&&signalList.length>50&&s.scale<2&&!p.selected)continue;
      const city=feedSource(p.l)==='x';
      const suffix=city&&s.options.source==='both'&&!s.live?' · X':p.l.kind==='metro'?' metro':'';
      placeText(s,p.x,p.y,p.l.name+suffix,{font:alpha,offset:10,color:s.live?(city?'#e2cdff':'#aaeddf'):'#f1f6ee',weight:650,id:p.l.id});
    }else {
      const name=p.kind==='national'?p.l.name.toUpperCase()+' · '+(feedSource(p.l)==='x'?'X':'GOOGLE'):p.l.id==='US-NY'?'New York State':p.l.name;
      areaText(s,p,name,p.kind==='national'?alpha:alpha+.25);
    }
  }
  for (const p of inactive) {
    if(p.kind!=='local')continue;
    if(s.locations.length>60 && s.scale<2) continue;
    marker(s,p.l,p.x,p.y,false,false,false);
    if(s.scale>2.2)placeText(s,p.x,p.y,p.l.name+(p.l.kind==='metro'?' metro':''),{font:9.5,offset:6,color:'#9aafb0',weight:500});
  }
  for(const p of signalList.filter(p=>p.kind==='local'))marker(s,p.l,p.x,p.y,p.active,p.recent,p.selected);
  const figure=s.w<500?11:13;
  const hasCountry=(id)=>signalList.some(p=>p.l.kind==='country'&&p.l.country===id);
  if(!hasCountry('CA'))mapTitle(s,'CANADA',-102.2,56.3,figure,3.5);
  if(!hasCountry('US'))mapTitle(s,'UNITED STATES',-100.8,38.2,figure-1,2.2);
  mapTitle(s,'MEXICO',-104,26.2,10,2.2,{fill:'#8ea9ab'});
  mapTitle(s,'GREENLAND',-42.5,71.1,9,1.8,{fill:'#8ea9ab'});
  const hydroType={'font-family':'Georgia, serif','font-style':'italic','font-weight':400,fill:'#96b9c4','stroke-width':'1.5',stroke:water};
  const oceans=[['Pacific Ocean',-136,36.5],['Atlantic Ocean',-60.5,34.1],['Gulf of Mexico',-90.4,25.6],['Hudson Bay',-84.8,59.3],['Labrador Sea',-52.8,58.5],['Beaufort Sea',-140,72.3]];
  for(const [name,lon,lat] of oceans)mapTitle(s,name,lon,lat,s.w<500?11.5:15,.65,hydroType);
  if(s.scale>1.7){
    const lakes=[['Lake Superior',-87.6,47.63],['Lake Huron',-82.45,44.72],['Lake Michigan',-87.06,44.00],['Lake Erie',-81.26,42.18],['Lake Ontario',-77.87,43.63],['Lake Winnipeg',-98.05,52.02],['Great Slave Lake',-114.04,61.64],['Great Bear Lake',-120.7,65.95]];
    for(const [name,lon,lat] of lakes)mapTitle(s,name,lon,lat,10.2,.12,hydroType);
  }
  for(const [name,lon,lat] of s.live?[]:basePlaces) {
    const [x,y]=screen(s,...project(lon,lat));
    if(!inFrame(s,x,y,9)||signalList.some(p=>Math.hypot(p.x-x,p.y-y)<11||normalize(p.l.name)===normalize(name)))continue;
    if(s.w<450&&s.scale<1)continue;
    const before=s.taken.length;
    placeText(s,x,y,name,{font:9.5,offset:5,color:'#b3c2bb',weight:450});
    if(s.taken.length!==before)s.labels.append(el('circle',{cx:x,cy:y,r:1.55,fill:'#a5b5ab'}));
  }
  if(s.scale>1.7)for(const r of atlas.regions) {
    const [x,y]=screen(s,...r.label);
    if(!inFrame(s,x,y,22)||signalList.some(p=>p.l.name===r.name))continue;
    const text=r.name.toUpperCase();
    if(reserve(s,x,y,text.length*6,9,'middle'))label(s.labels,x,y,text,{'font-size':9,fill:'#a6b9b1','text-anchor':'middle','letter-spacing':1,'font-weight':550});
  }
  drawInsets(s);
  drawFurniture(s);
}

function sameRankDetails(a,b) {
  return a===b||(a?.time===b?.time&&a?.total===b?.total&&a?.failedAt===b?.failedAt&&a?.firstSeenAt===b?.firstSeenAt);
}

// When the same feeds are lit at the same ranks, the geometry, pins and label
// layout already match. Later successful or failed polls can still change the
// exact timestamp and first-seen text exposed by a symbol.
function updateReplayDetails(s,active,newest,rows) {
  const changed=new Set();
  for(const location of s.locations){
    const id=location.id,old=s.rankById.get(id),next=rows.get(id);
    if(s.active.has(id)!==active.has(id)||s.newest.has(id)!==newest.has(id)||old?.rank!==next?.rank)return false;
    if(!sameRankDetails(old,next))changed.add(id);
  }
  if(changed.size)for(const node of s.svg.querySelectorAll('[data-symbol][data-location]')){
    const id=node.dataset.location;
    if(!changed.has(id))continue;
    const attrs=symbolAttributes(s.byId.get(id),node.dataset.symbol,active.has(id),newest.has(id),
      id===s.options.selectedId,false,rows.get(id));
    setAttr(node,'aria-label',attrs['aria-label']);
    const title=node.querySelector('title');
    if(title && title.textContent!==attrs['aria-label'])title.textContent=attrs['aria-label'];
    if(node.dataset.symbol!=='national'||!node.closest('[data-inset]'))setAttr(node,'tabindex',attrs.tabindex);
  }
  for(const id of changed){
    const location=s.byId.get(id),region=s.regionState.get(location.geo||id);
    if(region?.l===location)region.row=rows.get(id);
  }
  return true;
}

export function renderMap(svg,options={}) {
  const s=sessions.get(svg)||create(svg);
  const previousMode=s.live,previous=s.options;
  s.options=options;s.live=options.mode==='live';
  const source=options.source||'google',view=options.view||'all';
  const newLocations=previousMode!==s.live||previous.locations!==options.locations||previous.source!==options.source;
  if(newLocations){
    s.locations=(options.locations||[]).filter(l=>s.live?!(l.kind==='country'&&feedSource(l)==='x'):source==='both'||feedSource(l)===source);
    s.byId=new Map(s.locations.map(l=>[l.id,l]));
    s.byCode=new Map(s.locations.filter(l=>feedSource(l)==='google'&&symbolKind(l)!=='local').map(l=>[l.kind==='country'?l.country:l.geo||l.id,l]));
    s.xCountries=new Map(s.locations.filter(l=>l.kind==='country'&&feedSource(l)==='x').map(l=>[l.country,l]));
  }
  const changedView=s.view!==view||s.live!==previousMode;
  const resized=(!s.w||s.hidden||changedView)&&size(s);
  if(changedView||(resized&&!s.interacted)){s.view=view;fit(s,view);}
  const active=new Set(options.activeIds),newest=new Set(options.newestIds),rows=options.rankById||new Map();
  const sameLayout=!s.live&&!newLocations&&!changedView&&!resized&&previous.selectedId===options.selectedId;
  const alreadyDrawn=sameLayout&&updateReplayDetails(s,active,newest,rows);
  s.rankById=rows;s.active=active;s.newest=newest;
  if(alreadyDrawn)return;
  setAttr(svg,'aria-label',s.live?'Browse Canadian and U.S. trend feeds. Scroll or use plus and minus to zoom from countries to regions and local feeds. Use the arrow keys to pan.':'Topic position at the replay time in Canadian and U.S. feeds, from blue at lower positions to red at number one.');
  draw(s,true,changedView);
}
