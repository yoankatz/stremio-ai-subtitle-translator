// Every subtitle listing goes through here, so the list the player sees, the
// timing check and the translation hints all see the same files.
//
// When an episode's id finds nothing, the same episode under its other
// numbering is tried (src/stremio/episodeAlternatives.js). Only when the id
// finds NOTHING: a listing that has files is about the right episode, and
// mixing in another numbering could bring another episode's files with it.

import { listOpenSubtitles } from './opensubtitlesV3.js';
import { listLanguageSource } from './languageSources.js';
import { episodeAlternatives } from '../stremio/episodeAlternatives.js';
import { logEvent } from '../util/log.js';

// The list must still come back at once. Work that misses this keeps going and
// fills the caches, so the next request (the download, a reopen) finds it.
const ALTERNATIVES_BUDGET_MS = 4_000;

const afterBudget = (value) => new Promise((resolve) => setTimeout(() => resolve(value), ALTERNATIVES_BUDGET_MS).unref());

async function firstAlternativeWithFiles(list, query, what) {
  for (const videoId of await episodeAlternatives(query.videoId)) {
    const found = await list({ ...query, videoId });
    if (found.length) {
      logEvent('listing-alternative', { videoId: query.videoId, used: videoId, what, files: found.length });
      return found;
    }
  }
  return [];
}

/**
 * @param {(query:object) => Promise<Array>} list
 * @param {object} query
 * @param {string} what for the log
 * @param {() => Promise<boolean>} [allowed] a further condition for trying the alternatives
 */
async function withAlternatives(list, query, what, allowed = async () => true) {
  const primary = await list(query);
  if (primary.length || query.type !== 'series' || !(await allowed())) return primary;
  const alternative = firstAlternativeWithFiles(list, query, what).catch((error) => {
    logEvent('listing-alternative-failed', { videoId: query.videoId, what, error: error.message });
    return [];
  });
  return Promise.race([alternative, afterBudget(primary)]);
}

/**
 * Every file OpenSubtitles lists for the video. Throws like listOpenSubtitles
 * when the main listing fails.
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 */
export const listAvailable = (query) => withAlternatives(listOpenSubtitles, query, 'opensubtitles');

/**
 * Target-language files from the language's own sources. Never throws.
 * The other numbering is tried here only when OpenSubtitles, too, has nothing
 * under the played id: these files go first in the list and are picked by
 * themselves, and the Hebrew sites were not seen to list by running number
 * (18 checks on 9 anime, 18.12.2026: one file, under its season numbering).
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 */
export const listTargetLanguage = (query) =>
  withAlternatives(listLanguageSource, query, 'language-sources', async () => {
    const openSubtitles = await listOpenSubtitles(query).catch(() => null);
    return Array.isArray(openSubtitles) && openSubtitles.length === 0;
  });
