// Long-running series (One Piece, Naruto, Detective Conan...) are split into
// seasons by Cinemeta, while subtitle sites number every episode straight
// through: One Piece "season 13, episode 4" is episode 385 there. When a
// season/episode lookup finds nothing, the same episode is asked for again as
// season 1, episode <running number> (seen 29.11.2026: 0 files for
// tt0388629:13:4, 9 for tt0388629:1:385, English among them).

import { loadMeta } from '../context/cinemeta.js';
import { fetchWithTimeout } from '../util/fetchWithTimeout.js';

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
export async function withRunningEpisode(query, list, load = loadMeta, search = searchSeries) {
  const found = await list(query);
  if (found.length || query.type !== 'series') return found;
  const running = await runningEpisodeId(query.videoId, load);
  const byRunning = running ? await list({ ...query, videoId: running }) : found;
  if (byRunning.length) return byRunning;
  // A later season filed on the sites as a title of its own.
  const split = await splitSeasonId(query.videoId, load, search);
  return split ? list({ ...query, videoId: split }) : byRunning;
}

// A show whose later seasons are separate titles on the subtitle sites:
// Cinemeta lists "The Black Adder" seasons 1-4 under one id, while the sites
// file season 2 under "Blackadder II" (tt0088484), season 3 under
// "Blackadder the Third"... (05.12.2026: 0 files for tt0084988:2:5, 62 for
// tt0088484:1:5, English among them). The later titles are found by name in
// Cinemeta's search, in order of year.
const SEARCH = 'https://v3-cinemeta.strem.io/catalog/series/top/search=';
const SPLIT_YEARS = 15;

const squash = (name) => String(name || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');
const firstYear = (meta) => Number(String(meta?.releaseInfo ?? meta?.year ?? '').match(/\d{4}/)?.[0]) || null;

async function searchSeries(query) {
  const res = await fetchWithTimeout(`${SEARCH}${encodeURIComponent(query)}.json`, { timeoutMs: 5_000 });
  if (!res.ok) return [];
  const body = await res.json().catch(() => null);
  return Array.isArray(body?.metas) ? body.metas : [];
}

/**
 * @param {string} videoId e.g. "tt0084988:2:5"
 * @returns {Promise<string|null>} e.g. "tt0088484:1:5", or null when no separate title is found
 */
export async function splitSeasonId(videoId, load = loadMeta, search = searchSeries) {
  const m = SERIES_EPISODE.exec(String(videoId));
  if (!m) return null;
  const [, imdbId, s, e] = m;
  const season = Number(s);
  if (season <= 1) return null;
  const meta = await load('series', imdbId).catch(() => null);
  const base = squash(meta?.name);
  const year = firstYear(meta);
  if (base.length < 4 || !year) return null;
  // The season must exist in the catalogue, and be one of a few (a long
  // series with many seasons is not a run of separate titles).
  const seasons = new Set((meta.videos || []).map((v) => Number(v.season)).filter((n) => n > 0));
  if (!seasons.has(season) || seasons.size > 8) return null;

  const plain = String(meta.name).replace(/^the\s+/i, '');
  const queries = [...new Set([meta.name, plain, base])];
  const found = new Map();
  for (const list of await Promise.all(queries.map((q) => search(q).catch(() => [])))) {
    for (const t of list) if (t?.id && t.id !== imdbId && !found.has(t.id)) found.set(t.id, t);
  }
  const later = [...found.values()]
    .filter((t) => squash(t.name).startsWith(base) && firstYear(t) > year && firstYear(t) <= year + SPLIT_YEARS)
    .sort((a, b) => firstYear(a) - firstYear(b));
  // Season 2 is the first later title, season 3 the second... and the
  // number of later titles must match the seasons after the first.
  if (later.length !== seasons.size - 1) return null;
  const title = later[season - 2];
  if (!title) return null;
  // A name and a year are not proof (a remake starts the same way: review
  // 05.12.2026, "The Office" 2001 and 2005): the title must be this season
  // itself - one season, as many episodes, first aired the same year.
  const own = (meta.videos || []).filter((v) => Number(v.season) === season);
  const ownYear = Math.min(...own.map((v) => Number(String(v.released || v.firstAired || '').slice(0, 4)) || Infinity));
  const other = await load('series', title.id).catch(() => null);
  const otherVideos = (other?.videos || []).filter((v) => Number(v.season) > 0);
  const otherSeasons = new Set(otherVideos.map((v) => Number(v.season)));
  if (otherSeasons.size !== 1 || otherVideos.length !== own.length) return null;
  if (Number.isFinite(ownYear) && ownYear !== firstYear(title)) return null;
  return `${title.id}:1:${Number(e)}`;
}
