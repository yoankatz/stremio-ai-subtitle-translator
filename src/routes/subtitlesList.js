// Answers "which subtitles exist for this video?". Stremio asks this the
// moment a stream opens.
//
// Two cases:
//   - Subtitles in the target language already exist for the video: they are
//     listed first, under the language's own code. The machine translation is
//     still offered, under its own label, and is made only if the viewer
//     picks it.
//   - None exist: the machine translation is listed under the language's code
//     (so a viewer whose player is set to that language gets it
//     automatically) and starts at once - by the time the player downloads
//     the file, most of the work is done.
//
// When the player says which file it plays (file name, hash), the order is
// decided by how well each subtitle's timing fits that file (src/sync/plan.js):
// the best fitting file comes first and is served with its timing fixed; when
// no existing file fits, the in-sync machine translation comes first and the
// unfitting files are listed under their own label.

import { createHash } from 'node:crypto';
import { target } from '../language/target.js';
import { resolveTarget } from '../stremio/resolveTarget.js';
import { findSubtitles } from '../sources/catalog.js';
import { encodeSource, encodeUrl, encodeVideo, sourceKey } from '../sources/sourceRef.js';
import { planSubtitles } from '../sync/plan.js';
import { helperAlive, requestTrack } from '../embedded/store.js';
import { warmTranslation } from '../jobs/translationJobs.js';
import { scheduleNextEpisode } from '../jobs/pretranslateNext.js';
import { logEvent } from '../util/log.js';

const fileUrl = (baseUrl, source, video) =>
  source.ref
    ? `${baseUrl}/sub/${encodeSource(source)}/${source.lang}/${encodeVideo(video)}/${encodeUrl(source.ref)}/translated.srt`
    : `${baseUrl}/sub/${encodeSource(source)}/${source.lang}/${encodeVideo(video)}/translated.srt`;

const fittedUrl = (baseUrl, url, ref) => `${baseUrl}/fit/${encodeUrl(url)}/${encodeUrl(ref)}/fitted.srt`;

const shortHash = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

function warmUp(first, video) {
  // Not awaited: the list must return at once. Failures are logged by the job.
  warmTranslation(first, video).catch((error) => logEvent('warm-failed', { error: error.message }));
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
    // Ask the helper on the viewer's device for the English track inside this
    // very file; the first entry (/best) waits for it when it is fetched.
    const trackKey = requestTrack(found.file, resolved.videoId);
    const helperRunning = helperAlive();
    const plan = await planSubtitles(found, { codes: target.codes });
    // With the helper running the file's own track will be translated instead,
    // so the online source is not translated ahead of it (free-tier quota).
    if (plan.aiFirst && plan.sources.length && !(trackKey && helperRunning)) warmUp(plan.sources[0], video);
    // The next episode is translated ahead whenever it has no Hebrew, helper
    // or not (05.12.2026: with a helper running it never was, and an episode
    // whose file has no English track waited 25 s for its translation).
    scheduleNextEpisode(resolved.parsed, extra);

    logEvent('list', {
      videoId,
      resolved: resolved.videoId,
      found: found.available.length,
      existing: plan.existing.length,
      offered: plan.sources.length,
      file: found.file.filename || null,
      hash: Boolean(found.file.videoHash),
      mode: plan.mode,
      reference: plan.reference?.why || null,
      ...plan.counts,
      aiFirst: plan.aiFirst,
      helper: helperRunning,
    });

    // The language's code is what makes Stremio pick a subtitle by itself
    // (the first one with that code). Any other text is shown as its own
    // entry in the language menu.
    const existing = (s) => ({
      id: `existing-${shortHash(s.url)}`,
      url: s.fitted ? fittedUrl(baseUrl, s.url, plan.reference.url) : s.url,
      lang: s.label === 'other' ? target.strings.otherReleaseLabel : target.code,
    });
    const machine = (source) => ({
      id: `ai-${sourceKey(source)}`,
      url: fileUrl(baseUrl, source, video),
      lang: plan.aiFirst ? target.code : target.strings.machineLabel,
    });
    const inLanguage = plan.existing.filter((s) => s.label === 'code').map(existing);
    const elsewhere = plan.existing.filter((s) => s.label === 'other').map(existing);
    const translations = plan.sources.map(machine);
    // With a file name, one entry decides at download time (src/routes/bestFile.js)
    // and comes first, so it is the one the player picks by itself.
    const best = trackKey
      ? [{ id: `best-${trackKey}`, url: `${baseUrl}/best/${encodeVideo(video)}/${encodeUrl(extra)}/best.srt`, lang: target.code }]
      : [];

    return {
      subtitles: plan.aiFirst
        ? [...best, ...translations, ...inLanguage, ...elsewhere]
        : [...best, ...inLanguage, ...translations, ...elsewhere],
    };
  } catch (error) {
    // An empty list is harmless; an error page would not be.
    logEvent('list-failed', { videoId, error: error.message });
    return { subtitles: [] };
  }
}
