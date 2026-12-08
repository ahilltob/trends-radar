const reference = {
  type:'object',additionalProperties:false,required:['sourceId','passageId'],
  properties:{sourceId:{type:'integer',minimum:1},passageId:{type:'integer',minimum:1}}
};
const kinds = ['likely_trigger','reported_context'];
export const xPassageFormat = {
  name:'x_trend_passages',type:'json_schema',strict:true,
  schema:{type:'object',additionalProperties:false,required:['claims'],properties:{
    claims:{type:'array',maxItems:3,items:{type:'object',additionalProperties:false,required:['kind','statement','support'],
      properties:{kind:{type:'string',enum:kinds},statement:{type:'string'},
        support:{type:'array',minItems:1,maxItems:3,items:reference}}}}
  }}
};

const sentences = new Intl.Segmenter(undefined,{granularity:'sentence'});
const boilerplate = /^(?:byline:|https?:\/\/|(?:advertisement|subscribe(?: now| to (?:our|the) newsletter)?|sign in(?: to continue)?|read more|share this (?:article|story)|all rights reserved)[.!]?$)/iu;
const short = text=>(text.match(/[\p{L}\p{N}]/gu) || []).length<12;
function abbreviationBoundary(before,after) {
  if (/\b(?:Mr|Mrs|Ms|Dr|Prof|St|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.$/iu.test(before)) return true;
  if (/\b[ap]\.m\.$/iu.test(before)) return /^(?:[A-Z]{2,4}\b|on\b)/u.test(after);
  // The segmenter can split "U.S. Senate" and authors' initials.
  return /(?:\b(?:[\p{Lu}]\.){2,}|(?:^|\s)\p{Lu}\.)$/u.test(before) &&
    /^\p{Lu}/u.test(after) && !/^(?:The|It|In|On|At|We|They|This|That|He|She|But|By)\b/u.test(after);
}

function excerptPassages(excerpt) {
  const passages = [];
  for (const block of excerpt.split(/(?:\r?\n[ \t]*){2,}/u)) {
    // The reader may put its dated byline before a summary in the same paragraph.
    const paragraph = block.replace(/^\s*Byline:[^\n]{0,90}?(?:\d{4}-\d{2}-\d{2}|(?:19|20)\d{2})\.\s*/iu,'');
    let pending = '';
    for (const {segment} of sentences.segment(paragraph)) {
      const line = segment.trim();
      if (!line) continue;
      if (boilerplate.test(line)) {
        if (pending) passages.push(pending.trim());
        pending = '';
      } else if (!pending || abbreviationBoundary(pending.trimEnd(),line) || short(pending) || short(line)) {
        pending += segment;
      } else {
        passages.push(pending.trim());
        pending = segment;
      }
    }
    if (pending) passages.push(pending.trim());
  }
  return passages;
}

// Only text read from the source receives a selectable ID. Titles and dates
// remain metadata, and a source with no usable passages retains its position.
export function numberXPassages(sources) {
  return sources.map(({excerpt,...metadata},i)=>({...metadata,sourceId:i+1,
    passages:excerptPassages(typeof excerpt==='string' ? excerpt : '').map((text,j)=>({passageId:j+1,text}))}));
}

export function resolveXPassageClaims(claims, sources) {
  if (!Array.isArray(claims) || claims.length>3) return null;
  const verified = [];
  for (const claim of claims) {
    if (!kinds.includes(claim?.kind) || typeof claim.statement!=='string' ||
        !Array.isArray(claim.support) || !claim.support.length || claim.support.length>3) continue;
    const support = [];
    for (const ref of claim.support) {
      if (!ref || !Number.isInteger(ref.sourceId) || !Number.isInteger(ref.passageId) ||
          ref.sourceId<1 || ref.passageId<1 || Object.keys(ref).some(key=>key!=='sourceId' && key!=='passageId')) break;
      const source = sources[ref.sourceId-1];
      const passage = source?.passages[ref.passageId-1];
      if (source?.sourceId!==ref.sourceId || passage?.passageId!==ref.passageId) break;
      support.push({sourceId:ref.sourceId,quote:passage.text});
    }
    if (support.length===claim.support.length) verified.push({kind:claim.kind,statement:claim.statement,support});
  }
  return verified;
}
