import {answerSampleAsk} from './ask-sample.mjs';
import {postAreaLabel} from './x-post-display.mjs';

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone:'America/Toronto', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'
});
const sources = {both:'Google + X', google:'Google', x:'X'};
const countries = {CA:'Canada', US:'United States'};

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

function webUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

function sourceTitle(source) {
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  if (title) return title;
  const href = webUrl(source.url);
  if (href) {
    const url = new URL(href);
    const postId = /^(?:www\.)?(?:x|twitter)\.com$/i.test(url.hostname) && /\/status\/(\d+)\/?$/.exec(url.pathname)?.[1];
    return postId ? 'X post '+postId : url.hostname;
  }
  return [countries[source.placeId], sources[source.source] || 'Saved', 'feed record'].filter(Boolean).join(' ');
}

function sourceLink(source, label, onReplay) {
  const url = webUrl(source.url);
  if (url) {
    const link = element('a', 'ask-link', label);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  if (source.topicId) {
    const button = element('button','ask-link',label);
    button.type = 'button';
    button.title = 'Open replay';
    button.addEventListener('click', () => onReplay(source));
    return button;
  }
  return element('span','',label);
}

export function evidenceAnswer(result, onReplay) {
  const card = element('article','ask-answer');
  const entries = Array.isArray(result.sources) ? result.sources : [];
  const hasPostSources = entries.some(source => /^https:\/\/x\.com\//i.test(source.url || ''));
  const savedLabel = result.evidenceType === 'x_research' ? (entries.length ? 'Saved evidence' : 'Trends Radar') :
    result.evidenceType === 'x_posts' ? (hasPostSources ? 'Saved X posts' : 'X post lookup') : 'Saved feeds';
  const label = {sample:'Offline sample', saved:savedLabel, ai:'Trends Radar AI'}[result.mode] || 'Trends Radar';
  card.append(element('strong','ask-byline',label));
  const body = element('p','ask-answer-text');
  for (const portion of result.answer.split(/(\[\d+\])/)) {
    const number = /^\[(\d+)\]$/.exec(portion)?.[1];
    const source = number ? entries[Number(number)-1] : null;
    if (!source) body.append(document.createTextNode(portion));
    else {
      const link = sourceLink(source, portion, onReplay);
      const title = sourceTitle(source);
      link.title = title;
      link.setAttribute('aria-label', 'Source '+number+', '+title);
      body.append(link);
    }
  }
  card.append(body);
  if (result.notice) card.append(element('p','ask-notice',result.notice));
  if (entries.length) {
    const section = element('section','ask-sources');
    section.setAttribute('aria-label', 'Sources');
    section.append(element('strong','',entries.length+' '+(entries.length===1?'source':'sources')));
    const list = element('ol');
    for (const item of entries) {
      const row = element('li');
      const title = sourceTitle(item);
      if (item.topicId && !webUrl(item.url)) {
        row.append(document.createTextNode(title+' '));
        const replay = sourceLink(item, 'Open replay', onReplay);
        replay.setAttribute('aria-label', 'Open replay for '+title);
        row.append(replay);
      } else row.append(sourceLink(item, title, onReplay));
      list.append(row);
    }
    section.append(list);
    card.append(section);
  }
  return card;
}

export function mountAsk({onReplay}) {
  const get = id => document.getElementById(id);
  const panel = get('ask-panel'), input = get('ask-input'), turns = get('ask-turns');
  const start = get('ask-start'), progress = get('ask-progress'), send = get('ask-send');
  let scope, sample, key, history = [], lastQuestion, request, researchToken;

  function idle() {
    send.disabled = false;
    turns.removeAttribute('aria-busy');
    if (request) {
      clearTimeout(request.timeout);
      request.controller.abort();
      request = undefined;
    }
  }
  function reset() {
    if (panel.open) panel.close();
    idle();
    key = undefined;
    researchToken = undefined;
    history = [];
    turns.replaceChildren();
  }
  async function submit(question) {
    if (request || !question) return;
    input.value = '';
    send.disabled = true;
    start.hidden = true;
    turns.setAttribute('aria-busy','true');
    turns.append(element('p','ask-question',question));
    const liveXTopic = !sample && scope.mode === 'live' && scope.source === 'x' && Boolean(scope.topicId);
    progress.textContent = liveXTopic && question === 'Why is this trending?'
      ? 'Looking for news about this topic at the selected time…' : 'Checking the saved records…';
    progress.scrollIntoView({block:'nearest'});
    const controller = new AbortController();
    // A cold post lookup can run before the research clock starts. Let the hosted route finish both.
    const pending = {controller, question, timeout:setTimeout(() => controller.abort(), liveXTopic ? 120_000 : 75_000)};
    request = pending;
    const payload = {question, context:scope, history:history.slice(-6), ...(researchToken && {researchToken})};
    try {
      let result;
      if (sample) result = answerSampleAsk(payload);
      else {
        const response = await fetch('/api/ask', {method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify(payload), signal:controller.signal, cache:'no-store'});
        result = await response.json();
        if (!response.ok) throw new Error(result.error || 'The question could not be answered.');
      }
      if (request !== pending) return;
      if (typeof result.answer !== 'string' || !result.answer.trim()) throw new Error('The answer was empty. Try again.');
      researchToken = result.researchToken;
      history.push({role:'user',content:question}, {role:'assistant',content:result.answer.slice(0,1400)});
      history = history.slice(-6);
      lastQuestion = question;
      const answer = evidenceAnswer(result, onReplay);
      turns.append(answer);
      if (result.partial === true || result.researchStatus === 'inconclusive') {
        progress.textContent = result.notice || result.researchStatus ? '' : 'There wasn’t enough evidence for a full answer.';
      } else {
        progress.textContent = 'Answer ready.';
      }
      input.placeholder = 'Ask a follow-up…';
      answer.tabIndex = -1;
      answer.focus({preventScroll:true});
      answer.scrollIntoView({block:'nearest'});
    } catch (error) {
      if (request !== pending) return;
      const message = controller.signal.aborted ? 'The request took too long. Try again.' :
        error instanceof SyntaxError ? 'The question service is unavailable. Try again.' : error.message;
      progress.textContent = message;
      input.value = question;
      input.focus({preventScroll:true});
    } finally {
      if (request === pending) idle();
    }
  }
  function open(context, isSample, question) {
    const nextKey = JSON.stringify({...context, asOf:context.mode==='replay'?context.asOf:null, isSample});
    if (key !== nextKey) {
      idle();
      turns.replaceChildren();
      history = [];
      researchToken = undefined;
      lastQuestion = undefined;
      input.value = '';
      input.placeholder = 'Ask about a trend, place, or time…';
      progress.textContent = '';
      start.hidden = false;
    }
    scope = context; sample = isSample; key = nextKey;
    const place = context.placeName || countries[context.country] || 'Canada + U.S.';
    const stamp = context.mode==='replay' ? 'Replay · '+clock.format(new Date(context.asOf))+' ET' : 'Live map';
    const geography = context.postPlaceName ? [place+' X ranking', 'Posts tagged in '+postAreaLabel(context.postPlaceName)]
      : [place,sources[context.source]];
    get('ask-scope').textContent = [isSample?'Fictional sample':null, stamp, ...geography, context.topicTitle].filter(Boolean).join(' · ');
    const suggestions = get('ask-suggestions');
    suggestions.replaceChildren();
    const prompts = context.topicId ? ['Where has this topic shown up?', 'Why is this trending?'] :
      [context.placeId || context.country ? 'What ranked highest here?' : 'What ranked highest in Canada?'];
    for (const prompt of prompts) {
      const button = element('button','ask-suggestion',prompt);
      button.type = 'button';
      button.addEventListener('click', () => submit(prompt));
      suggestions.append(button);
    }
    if (!panel.open) panel.showModal();
    input.focus({preventScroll:true});
    if (question && question !== lastQuestion) submit(question);
  }
  get('ask-form').addEventListener('submit', event => {event.preventDefault(); submit(input.value.trim());});
  input.addEventListener('keydown', event => {
    if (event.key==='Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault(); submit(input.value.trim());
    }
  });
  get('ask-close').addEventListener('click', () => panel.close());
  panel.addEventListener('close', () => {
    if (panel.open || !request) return;
    input.value = request.question;
    idle();
    progress.textContent = 'Request stopped.';
  });
  panel.addEventListener('click', event => {
    if (event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if (event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) panel.close();
  });
  return {open, reset, close:() => panel.close()};
}
