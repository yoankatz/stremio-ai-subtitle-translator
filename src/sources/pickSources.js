// Chooses which source subtitles to translate. English first (best machine
// translation quality); if a title has no English at all, any other language
// is still better than no translation.

import { byRelease } from './releaseName.js';

const FALLBACK_LANGS = ['spa', 'fre', 'fra', 'ger', 'deu', 'ita', 'por', 'pob', 'dut', 'nld', 'rus', 'pol', 'tur', 'ara', 'jpn', 'kor', 'zho', 'zht', 'chi'];

/** Files in the target language are never a source: they are offered as they are. */
function poolFor(subtitles, targetCodes) {
  const usable = subtitles.filter((s) => !targetCodes.includes(s.lang));

  const english = usable.filter((s) => s.lang === 'eng');
  if (english.length) return english;

  for (const lang of FALLBACK_LANGS) {
    const found = usable.filter((s) => s.lang === lang);
    if (found.length) return found;
  }
  return usable;
}

/**
 * Made for the exact file first (OpenSubtitles' m:"h"), then made for the
 * played release (releaseName.js), then the listing's order. The timing check
 * still decides whether the first one is used (sync/chooseSource.js).
 * @param {Array<{url:string, lang:string, m?:string}>} subtitles
 * @param {number} max
 * @param {string[]} targetCodes the listing codes of the language being translated into
 * @param {string} [playedName] the played file's name
 * @returns {Array<{url:string, lang:string}>} best first, at most `max`.
 */
export function pickSources(subtitles, max, targetCodes, playedName = '') {
  const seen = new Set();
  return byRelease(poolFor(subtitles, targetCodes), playedName)
    .map((sub) => ({ url: sub.url, lang: sub.lang }))
    .filter((s) => !seen.has(s.url) && seen.add(s.url))
    .slice(0, max);
}
