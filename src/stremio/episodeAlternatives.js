// Other video ids the same episode may be listed under on subtitle sites:
// its running number (runningEpisode.js), and the separate title a later
// season is listed under (splitSeason.js). Used only to LIST subtitles:
// everything else - titles, cast, the timing check's key, the links - keeps
// the played id.

import { config } from '../config.js';
import { seriesMeta } from '../context/cinemeta.js';
import { logEvent } from '../util/log.js';
import { parseVideoId } from './ids.js';
import { runningAlternatives } from './runningEpisode.js';
import { splitSeasonId } from './splitSeasonLookup.js';

/**
 * @param {string} videoId e.g. "tt7263328:2:1"
 * @returns {Promise<string[]>} alternative ids, most likely first; [] when there are none
 */
export async function episodeAlternatives(videoId) {
  const parsed = parseVideoId(videoId);
  if (parsed?.kind !== 'imdb' || parsed.season === null) return [];

  const ids = [];
  if (config.runningEpisodes) {
    try {
      const meta = await seriesMeta(parsed.imdbId);
      ids.push(...runningAlternatives(parsed, meta?.videos));
    } catch (error) {
      logEvent('alternatives-failed', { videoId, error: error.message });
    }
  }
  if (config.splitSeasons) {
    try {
      const separate = await splitSeasonId(parsed);
      if (separate) ids.push(separate);
    } catch (error) {
      logEvent('split-season-failed', { videoId, error: error.message });
    }
  }
  return ids.filter((id) => id !== videoId);
}
