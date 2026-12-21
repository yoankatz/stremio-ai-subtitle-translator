// Given the files that carry the right timing, decide what to translate
// from, and how to move it onto that timing:
//
//   - a source that already belongs to the right timing: as it is;
//   - a source that has a sibling - another listed file that agrees with it
//     as it is - may belong to a real release of its own: as it is. When the
//     timing came from the majority, nobody knows which release is playing,
//     and moving it would be a guess that can spoil a correct subtitle.
//     (Measured 18.12.2026: Breaking Bad 1x3 and The Shawshank Redemption each
//     have an English source a few seconds off the majority, each with
//     siblings; Classroom of the Elite 1x1 has one that agrees with no file at
//     all.) A file matched to the played file's hash does say which release
//     is playing, so then siblings are no reason to leave a source alone;
//   - otherwise, a source that fits once shifted or stretched: moved;
//   - no source fits: translate from one of the correctly timed files
//     instead, even if it is not in English.

import { IDENTITY, fitTiming } from './fitTiming.js';
import { voteShift } from './vote.js';
import { isUsable } from './usable.js';
import { GONE, isGone } from './goneSource.js';

const yieldToServer = () => new Promise((resolve) => setImmediate(resolve));

const MIN_FIT_PEAK = 0.35; // measured right fits 0.43-0.98; wrong episode at most 0.17
const SURE_FIT_PEAK = 0.5; // one reference alone is trusted only above this
const SAME_SCALE = 0.002;
const SAME_SHIFT_MS = 1_500;
// Agreeing files still differ by up to a second or so (two releases' timings);
// the fit is measured against several and the middle one is kept, so no
// single file's quirk decides it.
const MEMBERS_TRIED = 5;

// Languages the translator handles best, for the fallback source. English
// first; after that, widely translated languages before the rest.
const SOURCE_LANG_ORDER = ['eng', 'spa', 'fre', 'por', 'pob', 'ita', 'ger', 'dut', 'nld', 'rus', 'pol', 'tur', 'ind', 'may', 'msa', 'vie', 'ara', 'jpn', 'kor', 'zht', 'zho', 'chi'];
const langRank = (lang) => {
  const i = SOURCE_LANG_ORDER.indexOf(lang);
  return i < 0 ? SOURCE_LANG_ORDER.length : i;
};

// Two files with the same number of lines starting at the same moments are
// copies of one file (often re-labelled as another language).
const sameFile = (a, b) => a.starts.length === b.starts.length && a.starts.slice(0, 8).every((t, i) => t === b.starts[i]);

/** Reference files to measure against: the fullest first, one per copy. */
function membersToTry(reference) {
  const picked = [];
  for (const member of [...reference.members].sort((a, b) => b.starts.length - a.starts.length)) {
    if (!picked.some((p) => sameFile(p, member))) picked.push(member);
    if (picked.length === MEMBERS_TRIED) break;
  }
  return picked;
}

/** The passing fit with the middle shift. */
const middle = (fits) => [...fits].sort((a, b) => a.shiftMs - b.shiftMs)[Math.floor((fits.length - 1) / 2)];

// A sibling agrees as it is, like two files of one release do. Even a copy
// (or a line-by-line translation) counts: when in doubt the source is left as
// it was before this check existed, which can never make things worse - only
// a source that agrees with no other file at all is moved.
const SIBLING_PEAK = 0.35;

/** Another listed file that shares the candidate's timing as it is. */
function hasSibling(candidate, files) {
  return files.some((f) => {
    if (f.url === candidate.url || !isUsable(f)) return false;
    const vote = voteShift(candidate.starts, f.starts, 1, { windowMs: 5_000 });
    return vote.peak >= SIBLING_PEAK && Math.abs(vote.shiftMs) <= SAME_SHIFT_MS;
  });
}

/**
 * @param {{url:string, starts:number[]}} candidate
 * @param {{kind?:'hash'|'consensus', members:Array<{url:string, starts:number[]}>}} reference
 * @param {Array<{url:string, starts:number[]}>} [files] every downloaded file, to look for siblings
 * @returns {Promise<{ok:boolean, fit:{scale:number, shiftMs:number}, peak:number, why?:string}>}
 */
export async function judgeCandidate(candidate, reference, files = []) {
  if (reference.members.some((m) => m.url === candidate.url)) return { ok: true, fit: IDENTITY, peak: 1, why: 'in-reference' };
  if (reference.kind !== 'hash' && hasSibling(candidate, files)) return { ok: true, fit: IDENTITY, peak: 1, why: 'own-release' };

  const fits = [];
  for (const member of membersToTry(reference)) {
    fits.push(fitTiming(candidate.starts, member.starts));
    // Each fit is a few hundred milliseconds of arithmetic; between them the
    // server goes back to answering players (held downloads keep trickling).
    await yieldToServer();
  }
  const passing = fits.filter((f) => f.peak >= MIN_FIT_PEAK).sort((a, b) => b.peak - a.peak);
  const best = passing[0];
  if (!best) return { ok: false, fit: IDENTITY, peak: Math.max(0, ...fits.map((f) => f.peak)) };

  // Two references agreeing on the same speed and shift, or one very clear fit.
  const agreeing = passing.filter((f) => Math.abs(f.scale - best.scale) <= SAME_SCALE && Math.abs(f.shiftMs - best.shiftMs) <= SAME_SHIFT_MS);
  const ok = agreeing.length >= 2 || best.peak >= SURE_FIT_PEAK;
  const chosen = agreeing.length >= 2 ? middle(agreeing) : best;
  // At normal speed, a shift within the spread of the agreeing files themselves
  // (two releases a second apart) is no evidence of a wrong timing: left alone.
  const withinSpread = Math.abs(chosen.scale - 1) < 0.0002 && Math.abs(chosen.shiftMs) <= SAME_SHIFT_MS;
  const fit = !ok || withinSpread ? IDENTITY : { scale: chosen.scale, shiftMs: chosen.shiftMs };
  return { ok, fit, peak: best.peak };
}

/**
 * @param {Array<{url:string, lang:string, starts:number[]}>} candidates translation sources, best first
 * @param {{members:Array<{url:string, lang:string, starts:number[]}>}} reference
 * @param {string[]} targetCodes the language being translated into (never a source)
 * @param {Array<{url:string, starts:number[]}>} [files] every downloaded file of the video
 * @returns {{chosen:{url:string, lang:string}|null, fit:object, why:string, verdicts:Map<string, object>}}
 */
export async function chooseSource(candidates, reference, targetCodes, files = []) {
  // Every candidate is judged, not just until the first fit: the player is
  // offered the other sources too, and each must be served on the right timing.
  const verdicts = new Map();
  let first = null;
  let unjudged = 0;
  for (const candidate of candidates) {
    // Gone for good: never servable, so judged unfit (goneSource.js).
    if (isGone(candidate)) {
      verdicts.set(candidate.url, GONE);
      continue;
    }
    // Not downloaded (a refusal, a timeout), or too short to measure: no
    // verdict either way. Such a source is served as it always was - a passing
    // download failure must never turn into a translation from another language.
    if (!isUsable(candidate)) {
      unjudged++;
      continue;
    }
    const verdict = await judgeCandidate(candidate, reference, files);
    verdicts.set(candidate.url, verdict);
    if (verdict.ok && !first) first = { candidate, verdict };
  }
  if (first) {
    return { chosen: { url: first.candidate.url, lang: first.candidate.lang }, fit: first.verdict.fit, why: 'source-fits', verdicts };
  }
  if (unjudged) return { chosen: null, fit: IDENTITY, why: 'sources-unchecked', verdicts };

  const fallback = reference.members
    .filter((m) => !targetCodes.includes(m.lang))
    .sort((a, b) => langRank(a.lang) - langRank(b.lang) || b.starts.length - a.starts.length)[0];
  if (!fallback) return { chosen: null, fit: IDENTITY, why: 'nothing-fits', verdicts };
  return { chosen: { url: fallback.url, lang: fallback.lang }, fit: IDENTITY, why: 'from-reference', verdicts };
}
