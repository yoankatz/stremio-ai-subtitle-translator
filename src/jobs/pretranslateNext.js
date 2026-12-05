// While an episode is being watched, the next one is translated quietly so
// it is ready the moment it starts.

import { config } from '../config.js';
import { nextEpisodeId } from '../stremio/ids.js';
import { resolveTarget } from '../stremio/resolveTarget.js';
import { findSubtitles } from '../sources/catalog.js';
import { ensureTranslation } from './translationJobs.js';
import { planSubtitles } from '../sync/plan.js';
import { target as targetLanguage } from '../language/target.js';
import { logEvent } from '../util/log.js';

const REMEMBER_MS = 6 * 60 * 60 * 1000;
const scheduled = new Map(); // next video id -> time scheduled
// The next episode's real file name, sent by the helper that plays the
// current one (it sees the torrent's file list): next video id -> extra.
const nextFiles = new Map();
const MAX_NEXT_FILES = 200;
const EPISODE_ID = /^(.+:)([0-9]+)$/;

/** @param {string} videoId the episode being played, e.g. "tt0084988:4:1" */
export function noteNextFile(videoId, filename) {
  const m = EPISODE_ID.exec(String(videoId));
  if (!m || !filename) return;
  nextFiles.set(`${m[1]}${Number(m[2]) + 1}`, `filename=${encodeURIComponent(filename)}`);
  while (nextFiles.size > MAX_NEXT_FILES) nextFiles.delete(nextFiles.keys().next().value);
}

/** The extra segment the next episode is looked up with: its real file name when a helper sent it. */
export const nextFileExtra = (nextId) => nextFiles.get(nextId) || '';

function alreadyScheduled(videoId) {
  const now = Date.now();
  for (const [id, at] of scheduled) if (now - at > REMEMBER_MS) scheduled.delete(id);
  if (scheduled.has(videoId)) return true;
  scheduled.set(videoId, now);
  return false;
}

/**
 * The next episode's file name as the same pack most likely names it: the
 * played file's name with the episode number one up ("S02E05" -> "S02E06").
 * The subtitle is then chosen for that release, the same choice the player's
 * request will make (05.12.2026: without it the next episode was translated
 * from another English file than the one the player then asked for - twice
 * the translation).
 * @returns {string} an extra segment ("filename=..."), or '' when not known
 */
export function nextEpisodeExtra(extra, parsed) {
  const filename = new URLSearchParams(String(extra || '')).get('filename') || '';
  if (!filename || parsed?.episode == null || parsed?.season == null) return '';
  const pattern = new RegExp(`(S0*${Number(parsed.season)}[ ._-]*E)0*${Number(parsed.episode)}(?![0-9])`, 'i');
  if (!pattern.test(filename)) return '';
  const next = filename.replace(pattern, (_, head) => `${head}${String(Number(parsed.episode) + 1).padStart(2, '0')}`);
  return `filename=${encodeURIComponent(next)}`;
}

async function pretranslate(videoId, extra = '') {
  const target = await resolveTarget(videoId);
  if (!target) return;
  const video = { type: target.type, videoId: target.videoId };
  const found = await findSubtitles({ ...video, ...(extra ? { extra } : {}) });
  // The same plan the player's request will make: a Hebrew file that fits is
  // used then, so nothing is translated ahead; otherwise its first source.
  const plan = await planSubtitles(found, { codes: targetLanguage.codes });
  if ((!plan.aiFirst && plan.existing.length) || !plan.sources.length) return;
  await ensureTranslation(plan.sources[0], { priority: 'background', video });
}

/**
 * @param {object} parsed the played episode's id, parsed
 * @param {string} [extra] the played file's extra segment (its name gives the release)
 */
export function scheduleNextEpisode(parsed, extra = '') {
  const nextId = nextEpisodeId(parsed);
  if (!nextId || alreadyScheduled(nextId)) return;
  const nextExtra = nextEpisodeExtra(extra, parsed);

  setTimeout(() => {
    pretranslate(nextId, nextFileExtra(nextId) || nextExtra).catch((error) => logEvent('pretranslate-failed', { videoId: nextId, error: error.message }));
  }, config.pretranslateDelayMs).unref();
}
