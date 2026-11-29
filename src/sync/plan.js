// Decides, for the file being played, which subtitle the player should pick
// by itself and which need their timing fixed.
//
// 1. A reference that is timed for this exact file: an OpenSubtitles file
//    whose hash matches the video, else one of the same release (release.js).
// 2. The best target-language candidates (by hash and release name) are
//    measured against it. Those that fit (after a shift, a frame-rate change
//    or cuts) are served fitted, best fit first.
// 3. When none fits, the machine translation of a source that fits the
//    reference comes first - in sync is worth more than a human file that
//    drifts - and the unfitting files stay available under their own label.
// Without a file name or hash nothing can be measured, and the plain order
// (by release name when there is a file name) is kept.

import { config } from '../config.js';
import { fitFor } from './fitFor.js';
import { fetchSubtitleText } from './fetchText.js';
import { MIN_FIT, isIdentity } from './fit.js';
import { rankExisting } from '../sources/existingTranslations.js';
import { parseRelease, strongMatch, subtitleReleaseName } from '../sources/release.js';

const CHECK_EXISTING = 4;
const MAX_FITTING = 3;
const MAX_LEFT = 2;

const langOrder = (codes) => (s) => (s.lang === 'eng' ? 0 : codes.includes(s.lang) ? 2 : 1);

/**
 * Files timed for the played file, best first: hash matches, then files of
 * the same release; English first in each group.
 * @returns {Array<{url:string, lang:string, why:'hash'|'release'}>}
 */
export function referenceCandidates(available, release, codes) {
  const order = langOrder(codes);
  const byLang = (a, b) => order(a) - order(b);
  const hashed = available.filter((s) => s.m === 'h').sort(byLang).map((s) => ({ url: s.url, lang: s.lang, why: 'hash' }));
  const same = release
    ? available
        .filter((s) => s.m !== 'h' && strongMatch(release, parseRelease(subtitleReleaseName(s))))
        .sort(byLang)
        .map((s) => ({ url: s.url, lang: s.lang, why: 'release' }))
    : [];
  return [...hashed, ...same];
}

/** @returns {{url:string, lang:string, why:'hash'|'release'} | null} */
export const chooseReference = (available, release, codes) => referenceCandidates(available, release, codes)[0] || null;

// A listed file can be gone from the source (OpenSubtitles answers HTTP 469
// "subtitle file doesnt exists", seen 29.11.2026): a dead first choice made
// the player show "the translation did not succeed". Files are checked
// before they are offered; one that cannot be checked in time is kept.
const canDownload = (url) => fetchSubtitleText(url, { timeoutMs: 4_000 }).then((text) => /-->|Dialogue:/.test(text), () => false);

/** Resolves to null instead of rejecting, and to null once the deadline passes. */
function within(promise, deadline) {
  const late = new Promise((resolve) => setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())).unref());
  return Promise.race([promise.catch(() => null), late]);
}

/**
 * @param {Awaited<ReturnType<import('../sources/catalog.js').findSubtitles>>} found
 * @param {{codes:string[], budgetMs?:number, fit?:typeof fitFor}} options fit replaces the network in tests
 * @returns {Promise<{
 *   mode:'plain'|'names'|'fit',
 *   reference:{url:string, lang:string, why:string}|null,
 *   existing:Array<{url:string, fitted:boolean, label:'code'|'other'}>,
 *   sources:Array<{url:string, lang:string, ref:string|null}>,
 *   aiFirst:boolean,
 *   counts:{fitting:number, unfit:number, unchecked:number}
 * }>}
 *   existing = target-language files in list order. fitted = serve through the
 *   timing fit. label 'other' = timing does not fit this file.
 *   sources = files to machine-translate, best first; ref = fit the
 *   translation onto this reference when it is served.
 *   aiFirst = the machine translation is the one the player should pick.
 */
export async function planSubtitles(found, { codes, budgetMs = config.syncBudgetMs, fit = fitFor, check = canDownload }) {
  const deadline = Date.now() + budgetMs;
  const alive = async (list) => {
    const results = await Promise.all(list.map((s) => within(check(s.url), deadline)));
    return list.filter((_, i) => results[i] !== false); // null = not known in time: kept
  };
  const liveSources = await alive(found.sources);

  const zero = { fitting: 0, unfit: 0, unchecked: 0 };
  const plain = {
    mode: found.file?.release ? 'names' : 'plain',
    reference: null,
    existing: found.existing.map((s) => ({ url: s.url, fitted: false, label: 'code' })),
    sources: liveSources.map((s) => ({ ...s, ref: null })),
    aiFirst: found.existing.length === 0,
    counts: zero,
  };
  if (!config.syncFit) return plain;

  let reference = null;
  for (const candidate of referenceCandidates(found.available, found.file?.release || null, codes).slice(0, 3)) {
    if ((await within(check(candidate.url), deadline)) !== false) {
      reference = candidate;
      break;
    }
  }
  if (!reference) return plain;
  const candidates = rankExisting(found.available, found.extra, { codes, release: found.file?.release || null }).slice(0, CHECK_EXISTING);

  const [checked, firstSourceFit] = await Promise.all([
    Promise.all(
      candidates.map(async (c) => {
        if (c.url === reference.url) return { ...c, peak: 1, identity: true };
        const r = await within(fit(reference.url, c.url), deadline);
        return r ? { ...c, peak: r.fit.peak, identity: isIdentity(r.fit) } : { ...c, peak: null, identity: false };
      }),
    ),
    liveSources[0] && liveSources[0].url !== reference.url ? within(fit(reference.url, liveSources[0].url), deadline) : null,
  ]);

  // The machine translation: the reference itself is in sync by construction;
  // any other source is fitted onto the reference when its file is served.
  let sources = liveSources.map((s) => ({ ...s, ref: s.url === reference.url ? null : reference.url }));
  const firstInSync = sources.length > 0 && (sources[0].ref === null || Boolean(firstSourceFit && firstSourceFit.fit.peak >= MIN_FIT));
  const referenceTranslatable = !codes.includes(reference.lang);
  if (!firstInSync && referenceTranslatable) {
    const keep = Math.max(1, sources.length);
    sources = [{ url: reference.url, lang: reference.lang, ref: null }, ...sources.filter((s) => s.url !== reference.url)].slice(0, keep);
  }
  const aiInSync = sources.length > 0 && (firstInSync || referenceTranslatable);

  // Fits within 0.05 of the best one are equally good: the better release
  // name (the candidates' own order) decides between them.
  const passing = checked.map((c, order) => ({ ...c, order })).filter((c) => c.peak !== null && c.peak >= MIN_FIT);
  const best = Math.max(0, ...passing.map((c) => c.peak));
  const top = (c) => (c.peak >= best - 0.05 ? 1 : 0);
  const fitting = passing.sort((a, b) => top(b) - top(a) || (top(a) ? a.order - b.order : b.peak - a.peak)).slice(0, MAX_FITTING);
  const unchecked = checked.filter((c) => c.peak === null).slice(0, MAX_LEFT);
  const unfit = checked.filter((c) => c.peak !== null && c.peak < MIN_FIT).slice(0, MAX_LEFT);
  const counts = { fitting: fitting.length, unfit: unfit.length, unchecked: unchecked.length };

  if (!fitting.length && !aiInSync) {
    // Nothing is known to fit: keep the best guess by name, as before.
    return { ...plain, mode: 'fit', reference, sources, counts };
  }

  return {
    mode: 'fit',
    reference,
    existing: [
      ...fitting.map((c) => ({ url: c.url, fitted: !c.identity, label: 'code' })),
      ...unchecked.map((c) => ({ url: c.url, fitted: false, label: 'code' })),
      ...unfit.map((c) => ({ url: c.url, fitted: false, label: 'other' })),
    ],
    sources,
    aiFirst: fitting.length === 0,
    counts,
  };
}
