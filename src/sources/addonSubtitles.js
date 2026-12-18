// Subtitles from another public Stremio subtitles addon (for Hebrew: Wizdom
// and Ktuvit). These addons understand IMDb ids only, which is why this server
// asks them itself: a video opened from an anime catalogue reaches them with
// an id they cannot use.
//
// The played file's description (extra) is passed on: both Hebrew addons then
// put the file made for that release first.

import { fetchWithTimeout } from '../util/fetchWithTimeout.js';

// Long enough for a first ask that is slow but answers: the caller does not
// wait this long (languageSources.js), the cache keeps a late answer.
const TIMEOUT_MS = 8_000;
const TAG = /^\[[^\]]*\]\s*/; // "[KTUVIT]Release.Name" -> "Release.Name"

/** Host names only - the addon's files must come from the addon itself. */
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/**
 * @param {string} base the addon's base URL ('' = switched off)
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 * @param {{lang:string, origin:string}} label language code and source name for each file
 * @returns {Promise<Array<{url:string, lang:string, name:string, origin:string}>>} the addon's order kept
 */
export async function listAddonSubtitles(base, { type, videoId, extra }, { lang, origin }) {
  if (!base) return [];
  const tail = extra ? `/${extra}` : '';
  const res = await fetchWithTimeout(`${base}/subtitles/${type}/${videoId}${tail}.json`, { timeoutMs: TIMEOUT_MS });
  if (!res.ok) throw new Error(`${origin} list HTTP ${res.status}`);

  const subtitles = (await res.json())?.subtitles;
  if (!Array.isArray(subtitles)) return [];
  const host = hostOf(base);
  return subtitles
    .filter((s) => typeof s?.url === 'string' && /^https:\/\//.test(s.url) && hostOf(s.url) === host)
    .map((s) => ({ url: s.url, lang, name: typeof s.id === 'string' ? s.id.replace(TAG, '') : '', origin }));
}
