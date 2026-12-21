// A source whose file is gone for good (removed from the site, OpenSubtitles'
// 469, too large - see sources/fileCache.js) can never be translated: a link
// that names it would only ever show the failure notice. Such a source gets a
// verdict of its own, so the player is served the plan's choice instead
// (serving.js) - even when the files agreed on no timing at all.
//
// Only a download that failed for good counts. A file missing for the moment
// (busy site, timeout) is still served as it is: it may well arrive.

import { IDENTITY } from './fitTiming.js';
import { isUsable } from './usable.js';

export const GONE = Object.freeze({ ok: false, fit: IDENTITY, peak: 0, why: 'gone' });

/** @param {{missing?:'gone'|'for-now'}} file a downloaded file (downloadFiles.js) */
export const isGone = (file) => file?.missing === 'gone';

/**
 * For a plan without a reference: the gone sources' verdicts, and the first
 * source that did download, served in their place as it is.
 * @param {Array<{url:string, lang:string, starts:number[], missing?:string}>} candidates sources, best first
 */
export function withoutGone(candidates) {
  const verdicts = new Map(candidates.filter(isGone).map((c) => [c.url, GONE]));
  const alive = verdicts.size ? candidates.find(isUsable) : undefined;
  return { verdicts, chosen: alive ? { url: alive.url, lang: alive.lang } : null };
}
