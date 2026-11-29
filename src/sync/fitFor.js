// The fit of one subtitle file onto a reference file, computed once and
// remembered: the list asks for it, and the player's download of the fitted
// file asks again.

import { fetchSubtitleText } from './fetchText.js';
import { fitFiles } from './fit.js';

const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 200;
const cache = new Map(); // "ref|cand" -> { at, promise }

/**
 * @returns {Promise<{fit:object, candidateText:string}>}
 */
export function fitFor(refUrl, candidateUrl, { timeoutMs = 5_000 } = {}) {
  const key = `${refUrl}|${candidateUrl}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.promise;

  const promise = Promise.all([fetchSubtitleText(refUrl, { timeoutMs }), fetchSubtitleText(candidateUrl, { timeoutMs })]).then(
    ([refText, candidateText]) => ({ fit: fitFiles(refText, candidateText), candidateText }),
  );
  cache.set(key, { at: now, promise });
  promise.catch(() => cache.delete(key));
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return promise;
}
