// When some listed files could not be downloaded even on a second try, the
// decision might have been different with them: the missing file could be the
// one that shows a source belongs to a real release, or could change which
// timing the majority has. So nothing is moved or replaced on such a plan -
// only what leaves a source exactly as it is stands. The plan is built again a
// couple of minutes later (timingPlan.js), with the files that did arrive
// already cached.

import { IDENTITY, isIdentity } from './fitTiming.js';

// A source gone for good stays judged so on an incomplete plan too: serving
// another source in its place can only help (goneSource.js).
const leavesAsIs = (verdict) => (verdict.ok && isIdentity(verdict.fit)) || verdict.why === 'gone';

/**
 * @param {{chosen:object|null, fit:object, why:string, verdicts:Map<string, object>}} choice from chooseSource
 * @returns {{chosen:object|null, fit:object, why:string, verdicts:Map<string, object>}}
 *   the same choice when it changes nothing; otherwise one that changes nothing.
 */
export function holdBack(choice) {
  const verdicts = new Map([...choice.verdicts].filter(([, verdict]) => leavesAsIs(verdict)));
  // A replacement from another language is never in the verdicts, so it drops out here.
  const chosen = choice.chosen && verdicts.has(choice.chosen.url) ? choice.chosen : null;
  const changed = verdicts.size !== choice.verdicts.size || chosen !== choice.chosen;
  return changed ? { chosen, fit: IDENTITY, why: 'held-back', verdicts } : choice;
}
