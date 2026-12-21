// Answers "which subtitles exist for this video?". Stremio asks this the
// moment a stream opens.
//
// Two cases:
//   - Subtitles in the target language already exist for the video: they are
//     listed first, under the language's own code (existingEntries.js). The
//     machine translation is still offered, under its own label, and is made
//     only if the viewer picks it.
//   - None exist - or the timing check found that every one of them was made
//     for another release: the machine translation is listed under the
//     language's code (so a viewer whose player is set to that language gets
//     it automatically) and starts at once - by the time the player
//     downloads the file, most of the work is done.
//
// The links carry the played file's description (Stremio's "extra"), so the
// timing check at download time is about the file actually being played.

import { target } from '../language/target.js';
import { resolveTarget } from '../stremio/resolveTarget.js';
import { findSubtitles } from '../sources/catalog.js';
import { encodeExtra, encodeSource, encodeVideo, sourceKey } from '../sources/sourceRef.js';
import { warmTranslation } from '../jobs/translationJobs.js';
import { scheduleNextEpisode } from '../jobs/pretranslateNext.js';
import { timingPlan } from '../sync/timingPlan.js';
import { servingFor } from '../sync/serving.js';
import { logEvent } from '../util/log.js';
import { existingEntries } from './existingEntries.js';

const fileUrl = (baseUrl, source, video, extra) =>
  `${baseUrl}/sub/${encodeSource(source)}/${source.lang}/${encodeVideo(video)}/${encodeExtra(extra)}/translated.srt`;

/**
 * Starts the work the player is about to ask for: the timing check first,
 * then the translation of whatever the check says to serve.
 */
function warmUp(first, video, extra, parsed) {
  // Not awaited: the list must return at once. Failures are logged by the jobs.
  timingPlan(video, extra)
    .then((plan) => {
      const serving = servingFor(plan, first);
      return warmTranslation(serving.source, video, serving.fit);
    })
    .catch((error) => logEvent('warm-failed', { error: error.message }));
  scheduleNextEpisode(parsed, extra);
}

/**
 * @param {{videoId:string, extra?:string, baseUrl:string}} request
 *   baseUrl already includes the secret segment.
 */
export async function subtitlesList({ videoId, extra, baseUrl }) {
  try {
    const resolved = await resolveTarget(videoId);
    if (!resolved) return { subtitles: [] };

    const video = { type: resolved.type, videoId: resolved.videoId };
    const found = await findSubtitles({ ...video, extra });
    const playedFileKnown = found.available.some((s) => s.m === 'h');
    const existing = await existingEntries(found.existing, video, extra, baseUrl, playedFileKnown);
    const translationFirst = !found.existing.length || existing.noneFits;
    if (translationFirst && found.sources.length) warmUp(found.sources[0], video, extra, resolved.parsed);

    logEvent('list', {
      videoId,
      resolved: resolved.videoId,
      found: found.available.length,
      existing: found.existing.length,
      offered: found.sources.length,
      ...(existing.states.length && { existingTiming: existing.states.join(',') }),
    });
    // The language's code is what makes Stremio pick a subtitle by itself.
    // Any other text is shown as its own entry in the language menu.
    const machine = found.sources.map((source) => ({
      id: `ai-${sourceKey(source)}`,
      url: fileUrl(baseUrl, source, video, extra),
      lang: translationFirst ? target.code : target.strings.machineLabel,
    }));
    return { subtitles: [...existing.first, ...machine, ...existing.last] };
  } catch (error) {
    // An empty list is harmless; an error page would not be.
    logEvent('list-failed', { videoId, error: error.message });
    return { subtitles: [] };
  }
}
