// The list entries for subtitles that already exist in the target language.
//
// Each is linked through this server (routes/existingFile.js), so its timing
// is checked against the played file before the player gets it. When the
// check is known in time for the list, it also decides the order:
//   - files that fit (as they are, or once moved) are listed under the
//     language's code, which is what makes Stremio pick one by itself;
//   - a moved file's as-published copy stays available under its own label;
//   - files that score like another episode are listed under a label of
//     their own, so the player does not pick them by itself (an unclear
//     score keeps the file where it was - existingVerdict.js);
//   - when none fits, the caller puts the machine translation first.
// When the check is not known in time, the list is what it always was; the
// timing is still checked when the file is downloaded.

import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { target } from '../language/target.js';
import { within } from '../http/held.js';
import { encodeExisting } from '../sources/existingRef.js';
import { encodeExtra, encodeVideo } from '../sources/sourceRef.js';
import { timingPlan } from '../sync/timingPlan.js';
import { existingVerdict } from '../sync/existingVerdict.js';

// The list must still come back quickly. The check keeps going after this, so
// the download a moment later finds it done. It is worth waiting for only
// when the site recognised the played file (a hash match): without one, every
// Hebrew file measured stayed as it was, so the wait would only delay the
// list (first opens took 4-7 s on the server, 18.12.2026). A check already
// done is still used.
const LIST_WAIT_MS = 3_000;
const DONE_ALREADY_MS = 300;

const shortHash = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

const fitUrl = (baseUrl, sub, video, extra) =>
  `${baseUrl}/fit/${encodeExisting(sub.url)}/${target.code}/${encodeVideo(video)}/${encodeExtra(extra)}/subtitle.srt`;

/** Verdicts for every existing file, or null when they are not known within the wait. */
async function verdictsInTime(existing, video, extra, waitMs) {
  const all = timingPlan(video, extra).then((plan) => Promise.all(existing.map((sub) => existingVerdict(plan, { url: sub.url, lang: target.code }))));
  const result = await within(all.catch(() => null), waitMs);
  return result.done ? result.value : null;
}

/**
 * @param {Array<{url:string}>} existing best first (pickExisting)
 * @param {{type:'movie'|'series', videoId:string}} video
 * @param {string|undefined} extra the played file's description
 * @param {string} baseUrl includes the secret segment
 * @param {boolean} [playedFileKnown] the site matched the played file's hash
 * @returns {Promise<{first:Array, last:Array, noneFits:boolean, states:string[]}>}
 *   first: entries to list before the machine translation; last: after it.
 *   noneFits: every file was judged to belong to another release.
 */
export async function existingEntries(existing, video, extra, baseUrl, playedFileKnown = false) {
  if (!existing.length) return { first: [], last: [], noneFits: false, states: [] };
  const routed = config.syncCheck && config.fitExisting;
  const waitMs = playedFileKnown ? LIST_WAIT_MS : DONE_ALREADY_MS;
  const verdicts = routed ? await verdictsInTime(existing, video, extra, waitMs) : null;

  const first = [];
  const last = [];
  existing.forEach((sub, i) => {
    const verdict = verdicts?.[i];
    const id = `existing-${shortHash(sub.url)}`;
    if (verdict?.state === 'no-fit') {
      last.push({ id, url: sub.url, lang: target.strings.otherReleaseLabel });
      return;
    }
    first.push({ id, url: routed ? fitUrl(baseUrl, sub, video, extra) : sub.url, lang: target.code });
    if (verdict?.state === 'moved') first.push({ id: `${id}-original`, url: sub.url, lang: target.strings.originalTimingLabel });
  });

  return {
    first,
    last,
    noneFits: Boolean(verdicts) && verdicts.every((v) => v.state === 'no-fit'),
    states: verdicts ? verdicts.map((v) => v.state) : [],
  };
}
