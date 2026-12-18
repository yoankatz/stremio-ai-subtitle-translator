// Does a subtitle that already exists in the target language fit the played
// file? Judged by the same rules as a translation source (chooseSource.js),
// against the same files.
//
// What the rules mean for these files, measured 18.12.2026: of 13 titles, 5
// had existing Hebrew files and a timing that could be told; each of their 19
// Hebrew files agreed, as it was, with some other listed file (counting the
// other Hebrew files: before they counted, one Spirited Away file would have
// been moved). So without knowing which file is playing, none is moved. A
// file matched to the played file's hash does say which release is playing;
// then a file made for another release is moved onto it, or - when it does
// not fit at all - is no longer offered as THE subtitle.

import { IDENTITY, isIdentity } from './fitTiming.js';
import { judgeCandidate } from './chooseSource.js';
import { downloadFiles } from './downloadFiles.js';
import { isUsable } from './usable.js';

// One verdict per file per plan, shared by the list and the download. Kept
// with the plan object, so it goes when the plan does.
const verdictsByPlan = new WeakMap();

/**
 * @typedef {{state:'unknown'|'fits'|'moved'|'no-fit', fit:{scale:number, shiftMs:number}, settled:boolean}} ExistingVerdict
 *   unknown  nothing to judge by (no plan, no reference, file not had), or no
 *            clear answer: served as published
 *   fits     as it is
 *   moved    fits once moved by `fit`
 *   no-fit   made for something else (another episode, by its score)
 *   settled  worth a day in the player's cache
 */

const UNKNOWN = Object.freeze({ state: 'unknown', fit: IDENTITY, settled: false });

// Classroom of the Elite's English file against another episode scored at
// most 0.17; right fits measured 0.43-0.98 (chooseSource.js).
const OTHER_EPISODE_PEAK = 0.2;

/** The file as the plan downloaded it, or downloaded now (a link from an older list). */
async function downloaded(plan, file) {
  return plan.basis.existingFiles.find((f) => f.url === file.url) || (await downloadFiles([file]))[0];
}

async function judge(plan, file) {
  const { reference, files, existingFiles } = plan.basis;
  const own = await downloaded(plan, file);
  // A missing file of either kind might have changed the verdict: nothing is
  // moved or set aside then (as holdBack.js), and the player asks again soon.
  const incomplete = plan.incomplete || existingFiles.some((f) => f.missing === 'for-now');
  if (!isUsable(own)) return { ...UNKNOWN, settled: !incomplete && own.missing === 'gone' };

  // The other existing files count as siblings too: a file that agrees with
  // another site's file is left as it is, even when the two are copies of one
  // upload - when in doubt, the file as published (chooseSource.js).
  const verdict = await judgeCandidate(own, reference, [...files, ...existingFiles]);
  if (incomplete) return verdict.ok ? { state: 'fits', fit: IDENTITY, settled: false } : UNKNOWN;
  if (!verdict.ok) {
    // "Not a fit" is not "made for something else". Human subtitles split and
    // merge lines their own way, so a right file can score well under the bar
    // a move needs (simulated hash matches, 18.12.2026: 23 of 30 misses scored
    // 0.23-0.41). Only a score as low as another episode's sets a file aside;
    // anything between is served as published, as before the check.
    return verdict.peak <= OTHER_EPISODE_PEAK ? { state: 'no-fit', fit: IDENTITY, settled: true } : { ...UNKNOWN, settled: true };
  }
  if (isIdentity(verdict.fit)) return { state: 'fits', fit: IDENTITY, settled: true };
  return { state: 'moved', fit: verdict.fit, settled: true };
}

/**
 * @param {object|null} plan from timingPlan()
 * @param {{url:string, lang:string}} file an existing target-language subtitle
 * @returns {Promise<ExistingVerdict>} never rejects
 */
export function existingVerdict(plan, file) {
  if (!plan?.basis) return Promise.resolve({ ...UNKNOWN, settled: Boolean(plan && !plan.incomplete) });
  if (!verdictsByPlan.has(plan)) verdictsByPlan.set(plan, new Map());
  const known = verdictsByPlan.get(plan);
  if (!known.has(file.url)) known.set(file.url, judge(plan, file).catch(() => UNKNOWN));
  return known.get(file.url);
}
