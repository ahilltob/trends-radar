import { randomUUID } from 'node:crypto';

// Standard gpt-5-mini, at most two Responses and four built-in web actions.
// Allow 400k input tokens per step ($0.25/M), 4k output tokens ($2/M)
// across both Responses, and $0.01 per web action. Round $0.648 up.
// Keep the limit in sync with the provider's bounds before changing either.
export const ASK_QUESTION_CENTS = 65;

export function askBudgetConfig(env = {}) {
  const value = String(env.AI_MONTHLY_BUDGET_USD ?? '').trim();
  const parts = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value);
  const cents = parts ? Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0')) : 0;
  const monthlyCents = cents <= 2_147_483_647 ? cents : 0;
  const enabled = env.ASK_AI_ENABLED === 'true' && Boolean(env.OPENAI_API_KEY?.trim()) && monthlyCents > 0;
  return {enabled, monthlyCents};
}

export async function reserveAskBudget({env, request}) {
  const {enabled, monthlyCents} = askBudgetConfig(env);
  const declined = reason => ({reserved:false, reason});
  if (!enabled) return declined('disabled');
  if (monthlyCents < ASK_QUESTION_CENTS) return declined('limit');
  if (typeof request !== 'function' || !/^[A-Za-z0-9_-]{43}$/.test(env.RADAR_READ_TOKEN || '')) {
    return declined('unavailable');
  }
  try {
    const result = await request('rpc/reserve_trends_radar_ask', {
      method:'POST',
      headers:{'Content-Type':'application/json', 'x-radar-read-token':env.RADAR_READ_TOKEN},
      body:JSON.stringify({
        p_attempt:randomUUID(), p_monthly_cents:monthlyCents, p_question_cents:ASK_QUESTION_CENTS
      })
    });
    if (!result.ok) return declined('unavailable');
    const state = await result.json();
    if (state === 'reserved') return {reserved:true, reason:'reserved'};
    if (state === 'limit') return declined('limit');
  } catch {
    // A lost response can mean the reservation was committed. Do not retry or
    // release it. The model caller must receive a definite grant first.
  }
  return declined('unavailable');
}
