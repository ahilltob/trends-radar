import { randomUUID } from 'node:crypto';

// Standard GPT-6 Luna at the global endpoint, checked 2026-12-07.
// https://developers.openai.com/api/docs/models/gpt-6-luna
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/guides/prompt-caching
// Integer nanodollars per token, and $0.01 per billable search.
const prices = {
  short: { input:100, cached:10, write30m:125, write12h:250, output:500 },
  long: { input:200, cached:20, write30m:250, write12h:500, output:750 }
};
const searchNanos = 10_000_000;
const isCount = value => Number.isSafeInteger(value) && value >= 0;

function costOf(record, usage, toolUsage, webEnabled) {
  if (!/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(record.model) || record.tier !== 'default') return null;
  const input = usage?.input_tokens;
  const output = usage?.output_tokens;
  const details = usage?.input_tokens_details;
  const cached = details?.cached_tokens;
  const writes = details?.cache_write_tokens;
  const lifetime = details?.cache_write_tokens_details;
  // Ask uses the default 30-minute cache lifetime and no custom breakpoints.
  const write30m = lifetime == null ? writes : lifetime.ttl_30m_tokens;
  const write12h = lifetime == null ? 0 : lifetime.ttl_12h_tokens;
  // The Responses API separates billable searches from page opens and other
  // tool actions. An absent report on a web-enabled request is unknown.
  // https://developers.openai.com/api/reference/resources/responses/methods/create
  const searches = webEnabled ? toolUsage?.web_search?.num_requests : 0;
  for (const [name, value] of Object.entries({input, output, cached, write30m, write12h, searches})) {
    if (isCount(value)) record[name] = value;
  }
  if (![input, output, cached, writes, write30m, write12h, searches].every(isCount)
    || cached + writes > input || write30m + write12h !== writes) return null;

  const rate = input > 272_000 ? prices.long : prices.short;
  const nanos = (input - cached - writes) * rate.input + cached * rate.cached
    + write30m * rate.write30m + write12h * rate.write12h + output * rate.output + searches * searchNanos;
  if (!Number.isSafeInteger(nanos)) return null;
  return Math.ceil(nanos / 1000);
}

function rejectedBeforeGeneration(status, data) {
  if (data?.id || data?.usage || !data?.error) return false;
  const {type, code} = data.error;
  if (status === 400) return type === 'invalid_request_error' || code === 'invalid_request_error';
  if (status === 401) return code === 'invalid_api_key' || type === 'authentication_error';
  if (status === 403) return type === 'permission_error' || code === 'model_not_found';
  if (status === 404) return code === 'model_not_found';
  return status === 429 && ['insufficient_quota','rate_limit_exceeded'].includes(code);
}

export function createAskUsage() {
  const calls = [];
  return {
    start(stage, webEnabled) {
      const record = {stage, clientRequestId:randomUUID(), costMicros:null};
      calls.push(record);
      return {
        clientRequestId:record.clientRequestId,
        received(response, data) {
          record.httpStatus = response.status;
          record.requestId = response.headers?.get?.('x-request-id') ?? null;
          record.responseId = data?.id ?? null;
          record.model = data?.model ?? null;
          record.tier = data?.service_tier ?? null;
          record.status = data?.status ?? null;
          if (response.ok && ['completed','incomplete','failed','cancelled'].includes(record.status)) {
            record.costMicros = costOf(record, data.usage, data.tool_usage, webEnabled);
          } else if (rejectedBeforeGeneration(response.status, data)) {
            // OpenAI rejected the request before generating a response.
            record.costMicros = 0;
          }
        }
      };
    },
    result() {
      const costMicros = calls.every(call => isCount(call.costMicros))
        ? calls.reduce((total, call) => total + call.costMicros, 0) : null;
      return {costMicros, calls:calls.map(call => ({...call}))};
    }
  };
}
