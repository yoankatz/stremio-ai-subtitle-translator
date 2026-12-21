// While an episode is being watched, the next one is translated quietly so
// it is ready the moment it starts.

import { config } from '../config.js';
import { nextEpisodeId } from '../stremio/ids.js';
import { resolveTarget } from '../stremio/resolveTarget.js';
import { findSubtitles } from '../sources/catalog.js';
import { ensureTranslation } from './translationJobs.js';
import { timingPlan } from '../sync/timingPlan.js';
import { servingFor } from '../sync/serving.js';
import { logEvent } from '../util/log.js';
import { nextEpisodeExtra } from './nextFileName.js';

const REMEMBER_MS = 6 * 60 * 60 * 1000;
const scheduled = new Map(); // next video id -> time scheduled

function alreadyScheduled(videoId) {
  const now = Date.now();
  for (const [id, at] of scheduled) if (now - at > REMEMBER_MS) scheduled.delete(id);
  if (scheduled.has(videoId)) return true;
  scheduled.set(videoId, now);
  return false;
}

/**
 * @param {string} videoId the next episode
 * @param {string|undefined} extra its file name, guessed (nextFileName.js); no fingerprint
 */
async function pretranslate(videoId, extra) {
  const target = await resolveTarget(videoId);
  if (!target) return;
  const video = { type: target.type, videoId: target.videoId };
  // No fingerprint is known yet. The guessed name gives the same order the
  // player will be offered (unless a hash match exists); a list that comes
  // back empty without a fingerprint is asked with a stand-in
  // (sources/standInFingerprint.js) - without it new anime list nothing here.
  const found = await findSubtitles({ ...video, extra });
  // An episode that already has Hebrew is not machine-translated ahead of time.
  if (found.existing.length || !found.sources.length) {
    logEvent('pretranslate-skipped', { videoId, why: found.existing.length ? 'existing' : 'no-source' });
    return;
  }
  // The played file of the next episode is not known yet, so the timing check
  // goes by what the listed files agree on.
  const serving = servingFor(await timingPlan(video, extra), found.sources[0]);
  await ensureTranslation(serving.source, { priority: 'background', video, fit: serving.fit });
}

/**
 * @param {object} parsed the played episode (stremio/ids.js)
 * @param {string|undefined} extra the played file's segment, still URL-encoded
 */
export function scheduleNextEpisode(parsed, extra) {
  const nextId = nextEpisodeId(parsed);
  if (!nextId || alreadyScheduled(nextId)) return;
  const nextExtra = nextEpisodeExtra(extra, parsed);

  setTimeout(() => {
    pretranslate(nextId, nextExtra).catch((error) => logEvent('pretranslate-failed', { videoId: nextId, error: error.message }));
  }, config.pretranslateDelayMs).unref();
}
