import { randomUUID } from 'node:crypto';

// The reserved allowance is intentionally larger than an expected Luna query.
// At most four web actions per question. An optional second discovery call
// may precede a tool-free synthesis of up to four bounded publisher excerpts.
// Keep the server and SQL reservation in sync if these limits or prices change.
export const ASK_QUESTION_CENTS = 65;

function budgetRequest(request, token, name, params) {
  return request('rpc/' + name, {
    method:'POST',
    headers:{'Content-Type':'application/json', 'x-radar-read-token':token},
    body:JSON.stringify(params)
  });
}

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
  const attempt = randomUUID();
  try {
    const result = await budgetRequest(request, env.RADAR_READ_TOKEN, 'reserve_trends_radar_ask', {
      p_attempt:attempt, p_monthly_cents:monthlyCents, p_question_cents:ASK_QUESTION_CENTS
    });
    if (!result.ok) return declined('unavailable');
    const state = await result.json();
    if (state === 'reserved') return {reserved:true, reason:'reserved', attempt};
    if (state === 'limit') return declined('limit');
  } catch {
    // The hold might have committed. This caller has not dispatched an OpenAI
    // request, so an operator can reconcile this exact attempt at zero.
    console.warn('Ask reservation unconfirmed before provider dispatch', {attempt});
  }
  return declined('unavailable');
}

export async function settleAskBudget({env, request, attempt, usage}) {
  const {costMicros, calls} = usage;
  const params = {p_attempt:attempt, p_cost_micros:costMicros, p_receipt:{calls}};
  // A retry is safe with the same attempt and cost, even if the first commit
  // succeeded and only the response was lost.
  for (let i = 0; i < 2; i++) {
    try {
      const result = await budgetRequest(request, env.RADAR_READ_TOKEN, 'settle_trends_radar_ask', params);
      if (result.ok) {
        const state = await result.json();
        if (state === 'settled' || (costMicros === null && state === 'pending')) return;
        break;
      }
    } catch {
      // Keep the evidence available if the database cannot record it.
    }
  }
  console.warn('Ask settlement requires reconciliation', {attempt, costMicros, calls});
}
