// Long-running series (One Piece, Naruto, Detective Conan...) are split into
// seasons by Cinemeta, while subtitle sites number every episode straight
// through: One Piece "season 13, episode 4" is episode 385 there. When a
// season/episode lookup finds nothing, the same episode is asked for again as
// season 1, episode <running number> (seen 29.11.2026: 0 files for
// tt0388629:13:4, 9 for tt0388629:1:385, English among them).

import { loadMeta } from '../context/cinemeta.js';

const SERIES_EPISODE = /^(tt\d+):(\d+):(\d+)$/;

/**
 * @param {string} videoId e.g. "tt0388629:13:4"
 * @returns {Promise<string|null>} e.g. "tt0388629:1:385", or null when it would not differ
 */
export async function runningEpisodeId(videoId, load = loadMeta) {
  const m = SERIES_EPISODE.exec(String(videoId));
  if (!m) return null;
  const [, imdbId, s, e] = m;
  const season = Number(s);
  const episode = Number(e);
  if (season <= 1) return null;

  const meta = await load('series', imdbId).catch(() => null);
  const numberOf = (v) => Number(v.episode ?? v.number);
  const videos = (meta?.videos || [])
    .filter((v) => Number(v.season) > 0 && Number.isFinite(numberOf(v)))
    .sort((a, b) => a.season - b.season || numberOf(a) - numberOf(b));
  const index = videos.findIndex((v) => Number(v.season) === season && numberOf(v) === episode);
  return index >= 0 ? `${imdbId}:1:${index + 1}` : null;
}

/**
 * Runs a lookup, and when it finds nothing for a later season, runs it again
 * with the running episode number.
 * @template T
 * @param {{type:string, videoId:string, extra?:string}} query
 * @param {(query:object) => Promise<T[]>} list
 * @returns {Promise<T[]>}
 */
export async function withRunningEpisode(query, list, load = loadMeta) {
  const found = await list(query);
  if (found.length || query.type !== 'series') return found;
  const running = await runningEpisodeId(query.videoId, load);
  return running ? list({ ...query, videoId: running }) : found;
}
