// Finds, and proves, the separate title a later season is listed under
// (see splitSeason.js for the rule). Asked only when an episode finds no
// subtitles under its own id, at most once a day per show: the answer - a
// mapping, or "not split" - is kept either way.

import { searchSeries, seriesMeta } from '../context/cinemeta.js';
import { mightBeLaterSeason, proveSplit, searchTerms, seasonsOf } from './splitSeason.js';

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SHOWS = 300;
const MAX_CANDIDATES = 8; // titles fetched per show; a split show has a handful
const answers = new Map(); // imdb id -> { at, promise of Map|null }

const titleOf = async (id) => {
  const meta = await seriesMeta(id);
  return meta ? { id, name: meta.name, seasons: seasonsOf(meta.videos) } : null;
};

/** Every title the catalogue's search finds under any of the show's names, the show itself left out. */
async function candidatesFor(base) {
  // The searches go out together: this runs inside the list's time budget (sources/listings.js).
  const results = await Promise.all(searchTerms(base.name).map((term) => searchSeries(term)));
  const found = new Map();
  for (const hit of results.flat()) if (mightBeLaterSeason(base, hit)) found.set(hit.id, hit);
  // Each later season needs a title of its own: with fewer titles there is no proof to fetch.
  if (found.size < base.seasons.size - 1) return [];
  const titles = await Promise.all([...found.keys()].slice(0, MAX_CANDIDATES).map(titleOf));
  return titles.filter(Boolean);
}

async function lookUp(imdbId) {
  const base = await titleOf(imdbId);
  if (!base || base.seasons.size < 2) return null;
  return proveSplit(base, await candidatesFor(base));
}

/** The show's proven split, kept for a day; a failed lookup is not kept. */
function splitFor(imdbId) {
  const hit = answers.get(imdbId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = lookUp(imdbId);
  promise.catch(() => answers.delete(imdbId));
  if (answers.size >= MAX_SHOWS) answers.delete(answers.keys().next().value);
  answers.set(imdbId, { at: Date.now(), promise });
  return promise;
}

/**
 * @param {{kind:'imdb', imdbId:string, season:number|null, episode:number|null}} parsed
 * @returns {Promise<string|null>} e.g. "tt0092324:1:1" for "tt0084988:3:1", or null
 */
export async function splitSeasonId(parsed) {
  if (parsed?.kind !== 'imdb' || !(parsed.season >= 2) || !(parsed.episode >= 1)) return null;
  const separate = (await splitFor(parsed.imdbId))?.get(parsed.season);
  return separate ? `${separate}:1:${parsed.episode}` : null;
}
