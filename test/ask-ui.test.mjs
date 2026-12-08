import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceAnswer } from '../public/ask-ui.mjs';

function documentFixture(t) {
  globalThis.document = {
    createTextNode: text => ({tag:'#text',textContent:text}),
    createElement: tag => ({tag, children:[], attributes:{},
      append(...nodes) { this.children.push(...nodes); },
      addEventListener(name, handler) { this['on'+name] = handler; },
      setAttribute(name, value) { this.attributes[name] = value; },
    }),
  };
  t.after(() => { delete globalThis.document; });
}

test('mixed citations keep visible, selectable source labels and their numbered destinations', t => {
  documentFixture(t);
  const sources = [
    {title:'@poster on X',url:'https://x.com/i/web/status/5432'},
    {title:'City rail service restored',url:'https://news.example/story'},
    {title:'SkyTrain · X · Canada',topicId:'skytrain',source:'x',placeId:'CA'},
  ];
  const replay = t.mock.fn();
  const card = evidenceAnswer({mode:'ai',evidenceType:'x_research',answer:'The incident [1] [2]. The feed [3].',sources}, replay);
  const [byline,body,section] = card.children;
  assert.equal(byline.textContent,'Trends Radar AI');
  assert.equal(section.tag,'section');
  const [count,list] = section.children;
  assert.equal(count.textContent,'3 sources');
  assert.equal(list.tag,'ol');
  const [post,article,feed] = list.children.map(row=>row.children);
  assert.deepEqual([post[0].textContent,article[0].textContent,feed[0].textContent.trim()],sources.map(source=>source.title));
  assert.equal(feed[0].tag,'#text');
  assert.deepEqual([post[0].href,article[0].href],sources.slice(0,2).map(source=>source.url));
  const refs = body.children.filter(node=>node.tag!=='#text');
  assert.deepEqual(refs.map(node=>node.attributes['aria-label']),sources.map((source,i)=>`Source ${i+1}, ${source.title}`));
  assert.deepEqual(refs.map(node=>node.textContent),['[1]','[2]','[3]']);
  assert.deepEqual(refs.slice(0,2).map(node=>node.href),[post[0].href,article[0].href]);
  feed[1].onclick();
  refs[2].onclick();
  assert.deepEqual(replay.mock.calls.map(call=>call.arguments),[[sources[2]],[sources[2]]]);
});

test('untitled sources have the same readable fallback in the answer and source list', t => {
  documentFixture(t);
  const card = evidenceAnswer({mode:'saved',evidenceType:'x_research',answer:'[1] [2] [3]',sources:[
    {title:' ',url:'https://x.com/i/web/status/4321'},
    {url:'https://news.example/story'},
    {topicId:'skytrain',source:'x',placeId:'CA'},
  ]},()=>{});
  const [byline,body,section] = card.children;
  assert.equal(byline.textContent,'Saved evidence');
  const titles = ['X post 4321','news.example','Canada X feed record'];
  assert.deepEqual(body.children.filter(node=>node.tag!=='#text').map(node=>node.title),titles);
  assert.deepEqual(section.children[1].children.map(row=>row.children[0].textContent.trim()),titles);
});
