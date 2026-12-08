import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const maxResearchTokenChars = 16 * 1024;
const maxPayloadBytes = 40 * 1024;
const lifetime = 30 * 60 * 1000;
const domain = 'trends-radar/ask/research-receipt/v1';

// Only the server can issue or read the carried passages. Bind the receipt to
// its map selection, excluding the live clock which advances between turns.
function receiptKey(readerToken) {
  return typeof readerToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(readerToken)
    ? createHmac('sha256', readerToken).update(domain).digest() : null;
}

function scopeBytes(context) {
  if (context?.mode !== 'live') return null;
  const label = s => typeof s === 'string' ? s.normalize('NFKC').trim().toLowerCase() : '';
  const scope = [domain, context.mode, context.source, label(context.country),
    context.placeId || '', label(context.placeName), context.topicId || '', label(context.topicTitle)];
  if (context.source === 'x' && context.observedAt) scope.push(context.observedAt);
  if (context.source === 'x' && context.postPlaceId && context.postPlaceId !== context.placeId) {
    scope.push(['postPlaceId',context.postPlaceId]);
  }
  return Buffer.from(JSON.stringify(scope));
}

function boundedEvidence(research) {
  if (!research || typeof research.topic !== 'string' || !research.topic.trim() || !Array.isArray(research.articles)) return null;
  const articles = [];
  for (const page of research.articles.slice(0,4)) {
    if (!page || typeof page.url !== 'string' || page.url.length > 2048 || typeof page.title !== 'string'
        || !page.title.trim() || typeof page.excerpt !== 'string' || !page.excerpt.trim()) continue;
    let url;
    try { url = new URL(page.url); } catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    articles.push({url:url.href,title:page.title.slice(0,300),
      publishedAt:typeof page.publishedAt === 'string' ? page.publishedAt.slice(0,64) : null,
      excerpt:page.excerpt.slice(0,1600)});
  }
  return articles.length ? {topic:research.topic.trim().slice(0,512),articles} : null;
}

export function issueResearchToken(research, context, readerToken, now = Date.now()) {
  const evidence = boundedEvidence(research);
  const scope = scopeBytes(context), key = receiptKey(readerToken);
  if (!evidence || !scope || !key) return null;
  const iv = randomBytes(12);
  // The size limit also handles lengthy non-ASCII text while retaining as many
  // pages as will fit. A failed receipt must never invalidate the answer.
  while (evidence.articles.length) {
    const payload = Buffer.from(JSON.stringify({issuedAt:now,evidence}));
    if (payload.length <= maxPayloadBytes) {
      const packed = deflateRawSync(payload);
      if (4 * Math.ceil((packed.length + 28) / 3) <= maxResearchTokenChars) {
        const cipher = createCipheriv('aes-256-gcm',key,iv);
        cipher.setAAD(scope);
        const content = Buffer.concat([cipher.update(packed),cipher.final()]);
        return Buffer.concat([iv,cipher.getAuthTag(),content]).toString('base64url');
      }
    }
    evidence.articles.pop();
  }
  return null;
}

export function readResearchToken(token, context, readerToken, now = Date.now()) {
  if (typeof token !== 'string' || token.length < 40 || token.length > maxResearchTokenChars ||
      !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const scope = scopeBytes(context), key = receiptKey(readerToken);
  if (!scope || !key) return null;
  try {
    const bytes = Buffer.from(token,'base64url');
    if (bytes.toString('base64url') !== token) return null;
    const decipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    decipher.setAAD(scope);
    decipher.setAuthTag(bytes.subarray(12,28));
    const packed = Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]);
    const {issuedAt,evidence} = JSON.parse(inflateRawSync(packed,{maxOutputLength:maxPayloadBytes}).toString());
    if (!Number.isSafeInteger(issuedAt) || issuedAt > now || now - issuedAt >= lifetime) return null;
    return boundedEvidence(evidence);
  } catch { return null; }
}

export function finalizeResearchAnswer(answer, context, readerToken) {
  const { researchContext, cacheClaims, ...publicAnswer } = answer;
  const token = issueResearchToken(researchContext,context,readerToken);
  return token ? {...publicAnswer,researchToken:token} : publicAnswer;
}
