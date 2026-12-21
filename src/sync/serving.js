// What to actually serve when the player asks for a machine translation of
// a given source: that source if it fits the played file's timing (moved onto
// it if needed), or the plan's better source when it was judged not to fit.

import { IDENTITY } from './fitTiming.js';

/**
 * @param {object|null} plan from timingPlan()
 * @param {{url:string, lang:string}} requested the source the link names
 * @returns {{source:{url:string, lang:string}, fit:{scale:number, shiftMs:number}, why:string}}
 *   why: fits | replaced | no-plan (nothing known) | unjudged (the source
 *   could not be checked) | nothing-better (judged unfit, no alternative)
 */
export function servingFor(plan, requested) {
  const verdict = plan?.verdicts?.get(requested.url);
  // Gone for good (goneSource.js): replaced even when no timing was agreed on.
  if (verdict?.why === 'gone') {
    return plan.chosen
      ? { source: plan.chosen, fit: plan.fit ?? IDENTITY, why: 'replaced' }
      : { source: requested, fit: IDENTITY, why: 'nothing-better' };
  }
  if (!plan?.reference) return { source: requested, fit: IDENTITY, why: 'no-plan' };

  if (!verdict) return { source: requested, fit: IDENTITY, why: 'unjudged' };
  if (verdict.ok) return { source: requested, fit: verdict.fit, why: 'fits' };
  if (plan.chosen) return { source: plan.chosen, fit: plan.fit, why: 'replaced' };
  return { source: requested, fit: IDENTITY, why: 'nothing-better' };
}

/** A decision worth keeping a day in a player's cache: a complete check that changed or confirmed something. */
export const isSettled = (plan, serving) => Boolean(plan && !plan.incomplete && serving.why !== 'unjudged');
