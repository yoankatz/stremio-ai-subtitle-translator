// Existing Hebrew subtitles from Ktuvit, through its public Stremio addon.
// Like Wizdom it names every file after the release it was made for
// ("[KTUVIT]<release>"), which is what lets the right one be picked for the
// file being played.

import { config } from '../config.js';
import { fetchWithTimeout } from '../util/fetchWithTimeout.js';

/**
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 * @returns {Promise<Array<{url:string, lang:'heb', name:string}>>} empty when Ktuvit has nothing
 */
export async function listKtuvit({ type, videoId, extra }) {
  if (!config.ktuvitBase) return [];
  const tail = extra ? `/${extra}` : '';
  const res = await fetchWithTimeout(`${config.ktuvitBase}/subtitles/${type}/${videoId}${tail}.json`, { timeoutMs: 4_000 });
  if (!res.ok) throw new Error(`Ktuvit list HTTP ${res.status}`);

  const subtitles = (await res.json())?.subtitles;
  return Array.isArray(subtitles)
    ? subtitles
        .filter((s) => typeof s?.url === 'string' && /^https:\/\//.test(s.url))
        .map((s) => ({ url: s.url, lang: 'heb', name: String(s.id || '').replace(/^\[[A-Z]+\]/, '') }))
    : [];
}
