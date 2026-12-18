// Subtitles that already exist in the target language for a video. When
// there are any, they are offered first and nothing is machine-translated
// until the viewer asks.
//
// "Existing" is all that can be said about them: nothing in the listings
// tells a professional translation from a fan's or from someone else's
// machine translation.

/** The first file of each language source (they order their own lists by the played file's name). */
function firstOfEachOrigin(extra) {
  const seen = new Set();
  return extra.filter((s) => !seen.has(s.origin) && seen.add(s.origin));
}

/**
 * @param {Array<{url:string, lang:string, m?:string}>} openSubtitles the OpenSubtitles listing
 * @param {Array<{url:string, name?:string, origin?:string}>} extra files from language-specific sources (already in the target language)
 * @param {{max:number, codes:string[]}} options codes = the listing codes that mean the target language
 * @returns {Array<{url:string, name?:string, origin:string}>} best guess at "fits this video" first
 */
export function pickExisting(openSubtitles, extra, { max, codes }) {
  const inTarget = openSubtitles.filter((s) => codes.includes(s.lang)).map((s) => ({ ...s, origin: 'opensubtitles' }));
  // m:"h" = the file was made for exactly this release, so its timing fits.
  const exact = inTarget.filter((s) => s.m === 'h');
  const others = inTarget.filter((s) => s.m !== 'h');
  // Each language source orders its own list by how well the file name matches the video.
  const ordered = [...exact, ...firstOfEachOrigin(extra), ...others, ...extra];

  const seen = new Set();
  return ordered
    .filter((s) => !seen.has(s.url) && seen.add(s.url))
    .slice(0, max)
    .map((s) => ({ url: s.url, ...(s.name ? { name: s.name } : {}), origin: s.origin || 'other' }));
}
