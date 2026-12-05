// Subtitles that already exist in the target language for a video. When
// there are any, they are offered first and nothing is machine-translated
// until the viewer asks.
//
// "Existing" is all that can be said about them: nothing in the listings
// tells a professional translation from a fan's or from someone else's
// machine translation.

import { parseRelease, releaseScore, subtitleReleaseName } from './release.js';

/**
 * Every existing target-language file, best fit for the played file first:
 * made for this exact file (hash match), then by how well its release name
 * fits the file name. Same release name ties keep the sources' own order.
 * @returns {Array<{url:string, name:string, hash:boolean, score:number}>}
 */
export function rankExisting(openSubtitles, extra, { codes, release }) {
  const all = [
    ...openSubtitles.filter((s) => codes.includes(s.lang)).map((s) => ({ url: s.url, name: subtitleReleaseName(s), hash: s.m === 'h' })),
    ...extra.map((s) => ({ url: s.url, name: subtitleReleaseName(s), hash: false })),
  ];
  const seen = new Set();
  return all
    .filter((s) => !seen.has(s.url) && seen.add(s.url))
    .map((s, index) => ({ ...s, index, score: release ? releaseScore(release, parseRelease(s.name)) : 0 }))
    .sort((a, b) => Number(b.hash) - Number(a.hash) || b.score - a.score || a.index - b.index)
    .map(({ index, ...s }) => s);
}

/**
 * @param {Array<{url:string, lang:string, m?:string}>} openSubtitles the OpenSubtitles listing
 * @param {Array<{url:string}>} extra files from a language-specific source (already in the target language)
 * @param {{max:number, codes:string[], release?:object|null}} options codes = the listing codes that mean the
 *   target language; release = the parsed name of the file being played (see release.js), when known
 * @returns {Array<{url:string}>} best guess at "fits this video" first
 */
export function pickExisting(openSubtitles, extra, { max, codes, release = null }) {
  if (release) return rankExisting(openSubtitles, extra, { codes, release }).slice(0, max).map((s) => ({ url: s.url }));

  const inTarget = openSubtitles.filter((s) => codes.includes(s.lang));
  // m:"h" = the file was made for exactly this release, so its timing fits.
  const exact = inTarget.filter((s) => s.m === 'h');
  const others = inTarget.filter((s) => s.m !== 'h');
  // The extra source orders its own list by how well the file name matches the video.
  const ordered = [...exact, ...extra.slice(0, 1), ...others, ...extra.slice(1)];

  const seen = new Set();
  return ordered
    .filter((s) => !seen.has(s.url) && seen.add(s.url))
    .slice(0, max)
    .map((s) => ({ url: s.url }));
}
