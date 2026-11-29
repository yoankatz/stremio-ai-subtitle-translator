// Everything that exists for one video, asked once and shared by the list
// the player sees, the translation and the next-episode job:
//   available  every subtitle file OpenSubtitles lists
//   extra      target-language files from a language-specific source
//   existing   subtitles that already exist in the target language
//   sources    the files worth translating from, best first

import { config } from '../config.js';
import { target } from '../language/target.js';
import { logEvent } from '../util/log.js';
import { listOpenSubtitles } from './opensubtitlesV3.js';
import { listWizdom } from './wizdom.js';
import { listKtuvit } from './ktuvit.js';
import { pickExisting } from './existingTranslations.js';
import { pickSources } from './pickSources.js';
import { readExtra } from './release.js';
import { withRunningEpisode } from '../stremio/runningEpisode.js';

const MAX_EXISTING = 3;

async function quietly(name, list, query) {
  try {
    return await list(query);
  } catch (error) {
    logEvent(`${name}-failed`, { videoId: query.videoId, error: error.message });
    return [];
  }
}

/**
 * Sources that carry one language only: Wizdom and Ktuvit, for Hebrew. A
 * source for another language would be added here. They are a second
 * opinion; when one is down the addon behaves as if it had nothing.
 * Every entry carries `name`, the release its file was made for.
 */
export async function listLanguageSource(query) {
  if (target.code !== 'heb') return [];
  const both = async (q) => {
    const [wizdom, ktuvit] = await Promise.all([quietly('wizdom', listWizdom, q), quietly('ktuvit', listKtuvit, q)]);
    return [...wizdom, ...ktuvit];
  };
  // Long-running series: nothing under season/episode -> try the running number.
  return withRunningEpisode(query, both);
}

/**
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 *   extra = Stremio's "filename=..&videoHash=..&videoSize=.." segment, when the player sent one.
 * @returns {Promise<{available:Array, extra:Array, existing:Array<{url:string}>, sources:Array<{url:string,lang:string}>, file:ReturnType<typeof readExtra>}>}
 *   file = what is known about the file being played; with a file name, the
 *   lists are ordered by how well each release fits it.
 */
export async function findSubtitles(query) {
  const [available, extra] = await Promise.all([listOpenSubtitles(query), listLanguageSource(query)]);
  const file = readExtra(query.extra);
  return {
    available,
    extra,
    file,
    existing: pickExisting(available, extra, { max: MAX_EXISTING, codes: target.codes, release: file.release }),
    sources: pickSources(available, config.maxVariants, target.codes, file.release),
  };
}
