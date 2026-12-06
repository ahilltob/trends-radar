const entities = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };

export function decodeXml(value) {
  return value.replace(/&(amp|apos|gt|lt|quot|#\d+|#x[\da-f]+);/gi, (original, key) => {
    if (key[0] !== '#') return entities[key] ?? original;
    const number = /^#x/i.test(key) ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number) : '\uFFFD';
  });
}

const punctuation = { nbsp:' ', ndash:'–', mdash:'—', lsquo:'‘', rsquo:'’', ldquo:'“', rdquo:'”', hellip:'…' };

export function plainFeedText(value) {
  return decodeXml(value)
    .replace(/<(script|style|figure)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(?:p|br|div|li|hr)\b[^>]*>/gi, ' ')
    .replace(/<\/?[a-z][a-z0-9:-]*(?:\s+[^<>]*)?\s*\/?>/gi, '')
    .replace(/&(nbsp|ndash|mdash|lsquo|rsquo|ldquo|rdquo|hellip);/gi, (_, key) => punctuation[key.toLowerCase()])
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
}

// Nested fields are opt-in by full path. A related article title is context
// for the current trend and must never replace the item's own title or URL.
export function readRss(xml, { fields, malformed, onItem, onChannelLink, allowAtom = false, newsSitemap = false, maxChars = 2_000_000 }) {
  if (typeof xml !== 'string' || xml.length > maxChars) throw malformed();
  const tokens = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/(\w[\w:.-]*)\s*>|<(\w[\w:.-]*)((?:[^'"<>]|"[^"]*"|'[^']*')*)>|([^<]+)/gy;
  const stack = [];
  let format, hasChannel = false, itemDepth;
  let item, field, fieldText, fieldDepth;

  function attribute(attributes, name) {
    const value = attributes.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(["\'])(.*?)\\1'))?.[2] ?? '';
    return decodeXml(value);
  }

  function startField(key) {
    field = key;
    fieldText = '';
    fieldDepth = stack.length + 1;
  }

  function closeElement(name) {
    if (stack.at(-1) !== name) throw malformed();
    if (stack.length === fieldDepth && field) {
      const value = fieldText.trim().replace(/\s+/g, ' ');
      if (value && field === 'author') (item.authors ??= []).push(value);
      else if (value && field === 'category') (item.categories ??= []).push(value);
      else if (value && field === 'relatedTitle') (item.relatedTitles ??= []).push(value);
      else if (value) item[field] = value;
      field = undefined;
    }
    if (stack.length === itemDepth && item) {
      onItem(item);
      item = undefined;
    }
    stack.pop();
  }

  while (tokens.lastIndex < xml.length) {
    const match = tokens.exec(xml);
    if (!match) throw malformed();
    const [token, cdata, closing, opening, attributes, characters] = match;
    if (opening) {
      if (!stack.length) {
        if (format) throw malformed();
        if (newsSitemap) {
          if (opening !== 'urlset' || attribute(attributes, 'xmlns') !== 'http://www.sitemaps.org/schemas/sitemap/0.9' ||
              attribute(attributes, 'xmlns:news') !== 'http://www.google.com/schemas/sitemap-news/0.9') throw malformed();
          format = 'sitemap';
          itemDepth = 2;
        } else if (opening === 'rss') { format = 'rss'; itemDepth = 3; }
        else if (allowAtom && /^(?:atom:)?feed$/.test(opening)) { format = 'atom'; itemDepth = 2; }
        else throw malformed();
      }
      const name = format === 'atom' ? opening.replace(/^atom:/, '') : opening;
      if (format === 'rss' && stack.length === 1 && name === 'channel') {
        if (hasChannel) throw malformed();
        hasChannel = true;
      } else if ((format === 'rss' && stack.length === 2 && stack[1] === 'channel' && name === 'item') ||
                 (format === 'atom' && stack.length === 1 && name === 'entry') ||
                 (format === 'sitemap' && stack.length === 1 && name === 'url')) {
        item = {};
      } else if (format === 'sitemap' && item) {
        // Each URL owns a loc and a Google News record. Other sitemap
        // extensions can have their own dates, titles and outbound links.
        if ((stack.length === 2 && name === 'loc') ||
            (stack.length === 3 && stack[2] === 'news:news' && name.startsWith('news:') && Object.hasOwn(fields, name))) {
          startField(fields[name]);
        }
      } else if (stack.length === itemDepth && item && Object.hasOwn(fields, name)) {
        if (format === 'atom' && name === 'link') {
          const rel = attribute(attributes, 'rel'), type = attribute(attributes, 'type');
          if ((!rel || rel === 'alternate') && (!type || type === 'text/html')) item.link = attribute(attributes, 'href');
        } else if (!(format === 'atom' && name === 'author')) {
          startField(fields[name]);
        }
      } else if (format === 'rss' && item && stack.length === itemDepth+1 && Object.hasOwn(fields, stack.at(-1)+'/'+name)) {
        startField(fields[stack.at(-1)+'/'+name]);
      } else if (format === 'atom' && stack.length === 3 && item && /^(?:atom:)?author$/.test(stack[2]) && name === 'name') {
        startField('author');
      } else if (stack.length === 2 && stack[1] === 'channel' && name === 'atom:link' && onChannelLink) {
        onChannelLink(attribute(attributes, 'rel'), attribute(attributes, 'href'));
      }
      // Atom XHTML summaries and RSS descriptions can have real block tags
      // instead of escaped markup. Keep adjacent paragraphs as distinct words.
      if (field === 'summary' && /^(?:[\w-]+:)?(?:p|br|div|li|hr)$/i.test(name)) fieldText += ' ';
      stack.push(opening);
      if (/\/\s*$/.test(attributes)) closeElement(opening);
    } else if (closing) {
      closeElement(closing);
    } else if (cdata !== undefined || characters !== undefined) {
      if (!stack.length && token.trim()) throw malformed();
      if (field && !(field === 'summary' && stack.slice(fieldDepth).some(tag => /^(?:[\w-]+:)?(?:script|style|figure)$/i.test(tag)))) {
        fieldText += cdata ?? decodeXml(characters);
      }
    }
  }
  if (stack.length || (!hasChannel && format !== 'atom' && format !== 'sitemap')) throw malformed();
}
