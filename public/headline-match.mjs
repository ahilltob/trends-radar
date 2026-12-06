// Compare published wording only. Keep topic variants distinct and never infer
// that an earlier headline caused a later sighting.
const filler = new Set(('a an and are as at be by en et de des du dans la le les un une ' +
  'aux au avec d l sur pour for from how in is it of on or the to what when who why with').split(' '));
const broadSingles = new Set(('news breaking latest today tomorrow yesterday update updates live watch video photos ' +
  'world national local international canada canadian us usa american america toronto montreal ottawa ' +
  'quebec ontario vancouver alberta politics sports sport weather winter summer storm election elections ' +
  'game games draw final finals highlights results weekend report reports president minister police team ' +
  'people stock market business money travel music film health science city state court courts school ' +
  'direct nouvelles actualites actualite politique meteo resultats ministre elections match pays monde ' +
  'ville hiver ete tempete saison lundi mardi mercredi jeudi vendredi samedi dimanche').split(' '));
const broadPhrases = new Set(['breaking news', 'latest news', 'live updates', 'live update', 'watch live',
  'read more', 'what to know', 'united states', 'united states of america', 'etats unis', 'new york',
  'new york city', 'los angeles', 'san francisco', 'quebec city', 'british columbia', 'en direct',
  'dernieres nouvelles', 'ce que l on sait']);

const fold = word => word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

function wordsIn(text) {
  if (typeof text !== 'string') return [];
  const words = [];
  const spelling = text.normalize('NFKC').replace(/(?:\b\p{L}\.){2,}/gu, value => value.replaceAll('.', ''));
  for (const match of spelling.matchAll(/[#@]?[\p{L}\p{M}\p{N}]+/gu)) {
    const tagged = /^[#@]/.test(match[0]);
    const original = tagged ? match[0].slice(1) : match[0];
    const parts = original.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
      .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').split(' ');
    for (const part of parts) words.push({ word:fold(part), original:part, tagged });
  }
  return words;
}

function allowsSingle(term, token, position) {
  if (broadSingles.has(term.word) || filler.has(term.word) || !/\p{L}/u.test(term.word)) return false;
  if (term.word.length >= 2 && /\d/.test(term.word)) return true;
  if (term.word.length < 3) return false;
  if (token.tagged) return true;
  if (/^\p{Lu}{3,}$/u.test(token.original)) return true;
  // A lowercase use of a surname can instead be a verb or ordinary noun.
  // Sentence-initial capitalization alone is too weak for a lowercase trend.
  return term.word.length >= 4 && /^\p{Lu}/u.test(token.original) &&
    (position > 0 || /^\p{Lu}/u.test(term.original));
}

function add(map, key, item) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(item);
}

export function indexHeadlineTopics(topics) {
  const byFirst = new Map(), joinedPhrases = new Map(), joinedTags = new Map();
  for (const [order, topic] of topics.entries()) {
    const terms = wordsIn(topic.title);
    if (!terms.length || terms.length > 30 || !terms.some(t => /\p{L}/u.test(t.word) && !filler.has(t.word))) continue;
    const phrase = terms.map(t => t.word).join(' ');
    if (broadPhrases.has(phrase) || (terms.length === 1 && broadSingles.has(phrase))) continue;
    const item = { topic, terms, order };
    add(byFirst, terms[0].word, item);
    if (terms.length > 1) add(joinedPhrases, phrase.replaceAll(' ', ''), item);
    else if (terms[0].tagged && phrase.length >= 6) add(joinedTags, phrase, item);
  }
  return function findMatches(title) {
    const words = wordsIn(title);
    const matched = new Set();
    for (const [i, token] of words.entries()) {
      for (const item of byFirst.get(token.word) || []) {
        const {terms} = item;
        if (terms.length === 1 ? allowsSingle(terms[0], token, i) :
          terms.every((term, j) => term.word === words[i+j]?.word)) matched.add(item);
      }
      // A source may write the same words as one lowercase hashtag.
      if (token.tagged) for (const item of joinedPhrases.get(token.word) || []) matched.add(item);
      if (!joinedTags.size || filler.has(token.word)) continue;
      let joined = token.word;
      for (let j = i+1; j < Math.min(i+6, words.length); j++) {
        joined += words[j].word;
        for (const item of joinedTags.get(joined) || []) matched.add(item);
      }
    }
    return [...matched].sort((a,b) => a.order-b.order).map(item => item.topic);
  };
}

export function findHeadlineMatches(headlineTitle, topics) {
  return indexHeadlineTopics(topics)(headlineTitle);
}

export function headlineMatchesTopic(headlineTitle, topicTitle) {
  return findHeadlineMatches(headlineTitle, [{ title:topicTitle }]).length > 0;
}
