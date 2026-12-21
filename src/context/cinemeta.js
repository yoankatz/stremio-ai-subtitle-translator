// What is being watched, by IMDb id: title, year, genres and the episode's
// own title. Comes from Stremio's Cinemeta, the same catalogue the player uses.

import { fetchWithTimeout } from '../util/fetchWithTimeout.js';

const BASE = 'https://v3-cinemeta.strem.io/meta';
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 300;

const cache = new Map(); // "series/tt123" -> { at, meta }

async function loadMeta(type, imdbId) {
  const key = `${type}/${imdbId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.meta;

  const res = await fetchWithTimeout(`${BASE}/${key}.json`, { timeoutMs: 5_000 });
  if (!res.ok) throw new Error(`Cinemeta HTTP ${res.status}`);
  const meta = (await res.json())?.meta || null;

  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), meta });
  return meta;
}

/** The show's Cinemeta record (episode list included), or null. Shared, cached for a day. */
export const seriesMeta = (imdbId) => loadMeta('series', imdbId);

const SEARCH = 'https://v3-cinemeta.strem.io/catalog/series/top';
const searches = new Map(); // term -> { at, found }

/**
 * Series whose name matches a search, as the catalogue's own search finds them.
 * @param {string} term
 * @returns {Promise<Array<{id:string, name:string}>>} cached for a day
 */
export async function searchSeries(term) {
  const hit = searches.get(term);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.found;

  const res = await fetchWithTimeout(`${SEARCH}/search=${encodeURIComponent(term)}.json`, { timeoutMs: 5_000 });
  if (!res.ok) throw new Error(`Cinemeta search HTTP ${res.status}`);
  const metas = (await res.json())?.metas;
  const found = (Array.isArray(metas) ? metas : [])
    .map((m) => ({ id: m?.imdb_id || m?.id, name: m?.name }))
    .filter((m) => typeof m.id === 'string' && /^tt\d+$/.test(m.id) && typeof m.name === 'string');

  if (searches.size >= MAX_ENTRIES) searches.delete(searches.keys().next().value);
  searches.set(term, { at: Date.now(), found });
  return found;
}

const firstYear = (meta) => Number(/\d{4}/.exec(String(meta?.year ?? meta?.releaseInfo ?? ''))?.[0]) || null;

/**
 * @param {{type:'movie'|'series', imdbId:string, season:number|null, episode:number|null}} video
 * @returns {Promise<{title:string, year:number|null, genres:string[], season?:number, episode?:number, episodeTitle?:string} | null>}
 */
export async function fetchTitle({ type, imdbId, season, episode }) {
  const meta = await loadMeta(type, imdbId);
  if (!meta?.name) return null;

  const info = { title: meta.name, year: firstYear(meta), genres: meta.genres || meta.genre || [] };
  if (season === null || episode === null) return info;

  const video = (meta.videos || []).find((v) => v.season === season && (v.episode ?? v.number) === episode);
  const episodeTitle = video?.name || video?.title;
  return { ...info, season, episode, ...(episodeTitle ? { episodeTitle } : {}) };
}
