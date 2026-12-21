// Everything that exists for one video, asked once and shared by the list
// the player sees, the translation and the next-episode job:
//   available  every subtitle file OpenSubtitles lists
//   extra      target-language files from a language-specific source
//   existing   subtitles that already exist in the target language
//   sources    the files worth translating from, best first

import { config } from '../config.js';
import { target } from '../language/target.js';
import { listAvailable, listTargetLanguage } from './listings.js';
import { pickExisting } from './existingTranslations.js';
import { pickSources } from './pickSources.js';
import { playedFileName } from './releaseName.js';

const MAX_EXISTING = 3;

/**
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 * @returns {Promise<{available:Array, extra:Array, existing:Array<{url:string, name?:string, origin?:string}>, sources:Array<{url:string,lang:string}>}>}
 */
export async function findSubtitles(query) {
  const [available, extra] = await Promise.all([listAvailable(query), listTargetLanguage(query)]);
  const playedName = playedFileName(query.extra);
  return {
    available,
    extra,
    existing: pickExisting(available, extra, { max: MAX_EXISTING, codes: target.codes, playedName }),
    sources: pickSources(available, config.maxVariants, target.codes, playedName),
  };
}
