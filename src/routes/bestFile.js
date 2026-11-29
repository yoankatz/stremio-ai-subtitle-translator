// The one Hebrew entry the player picks by itself: decides when the player
// downloads it, not when the list is built, because the best evidence of
// timing - the English track inside the played file, read by the helper on
// the viewer's device - arrives a little after the video opens.
//
//   1. The file's own English track arrived (or arrives while the request is held):
//      an existing human Hebrew file fitted onto it, when one fits;
//      otherwise a translation of that track. Either way in sync.
//   2. No track (another device, helper not running, no English inside):
//      the same choice the list makes (src/sync/plan.js).
//
// Like the translated file, the request is held open with a trickle of
// blank lines, because TV players download a subtitle once.

import { config } from '../config.js';
import { target } from '../language/target.js';
import { CORS, SRT_TYPE, sendSrt, sendText } from '../http/respond.js';
import { decodeVideo } from '../sources/sourceRef.js';
import { findSubtitles } from '../sources/catalog.js';
import { rankExisting } from '../sources/existingTranslations.js';
import { readExtra } from '../sources/release.js';
import { EMBEDDED_PREFIX } from '../sources/downloadSource.js';
import { planSubtitles } from '../sync/plan.js';
import { fitFor } from '../sync/fitFor.js';
import { fetchSubtitleText } from '../sync/fetchText.js';
import { MIN_FIT, applyFit, fitFiles, isIdentity } from '../sync/fit.js';
import { trackKeyFor, waitForTrack } from '../embedded/store.js';
import { ensureTranslation } from '../jobs/translationJobs.js';
import { noticeSrt } from '../srt/build.js';
import { logEvent } from '../util/log.js';
import { withFit } from './fittedFile.js';

// How long the viewer may be kept without a subtitle while the file's own
// track is read. Reading pulls the whole file through the torrent (an episode
// about one to two minutes on a TV box). Waiting the full time left the viewer
// with no subtitle for two minutes (29.11.2026), so after this the best other
// subtitle is served now, and the in-sync one is ready the next time.
const TRACK_WAIT_MS = 45_000;
// What is kept of the hold for translating the track (10-50 s seen).
const TRANSLATE_RESERVE_MS = 45_000;
const CHECK_EXISTING = 4;
const HELD_HEADERS = { ...CORS, 'Content-Type': SRT_TYPE, 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' };

/** The best existing human file fitted onto the played file's own track, if any fits. */
async function humanOnTrack(track, candidates) {
  const tried = await Promise.all(
    candidates.map(async (c, order) => {
      try {
        const text = await fetchSubtitleText(c.url, { timeoutMs: 8_000 });
        return { order, text, fit: fitFiles(track, text) };
      } catch {
        return null;
      }
    }),
  );
  const passing = tried.filter((t) => t && t.fit.peak >= MIN_FIT);
  if (!passing.length) return null;
  const best = Math.max(...passing.map((t) => t.fit.peak));
  // Within 0.05 of the best fit the better release name (earlier) wins.
  const pick = passing.filter((t) => t.fit.peak >= best - 0.05).sort((a, b) => a.order - b.order)[0];
  return { srt: isIdentity(pick.fit) ? pick.text : applyFit(pick.text, pick.fit), peak: pick.fit.peak };
}

async function choose(video, extra, deadline) {
  const file = readExtra(extra);
  const found = await findSubtitles({ ...video, extra });

  const key = trackKeyFor(file);
  const wait = Math.max(0, Math.min(TRACK_WAIT_MS, deadline - Date.now() - TRANSLATE_RESERVE_MS));
  const track = key ? await waitForTrack(key, wait) : null;

  if (track) {
    const candidates = rankExisting(found.available, found.extra, { codes: target.codes, release: file.release }).slice(0, CHECK_EXISTING);
    const human = await humanOnTrack(track, candidates);
    if (human) return { how: 'human-on-file-track', srt: human.srt, peak: human.peak };
    const { srt } = await ensureTranslation({ url: `${EMBEDDED_PREFIX}${key}`, lang: 'eng' }, { priority: 'interactive', video });
    return { how: 'translated-file-track', srt };
  }

  const plan = await planSubtitles(found, { codes: target.codes });
  if (!plan.aiFirst && plan.existing.length) {
    const first = plan.existing[0];
    if (first.fitted && plan.reference) {
      const result = await fitFor(plan.reference.url, first.url, { timeoutMs: 15_000 });
      return { how: 'human-fitted', srt: withFit(result.candidateText, result) };
    }
    return { how: 'human', srt: await fetchSubtitleText(first.url, { timeoutMs: 15_000 }) };
  }
  if (plan.sources.length) {
    const source = plan.sources[0];
    const [{ srt }, fitted] = await Promise.all([
      ensureTranslation(source, { priority: 'interactive', video }),
      source.ref ? fitFor(source.ref, source.url, { timeoutMs: 15_000 }).catch(() => null) : null,
    ]);
    return { how: 'translated', srt: withFit(srt, fitted) };
  }
  return null;
}

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref())]);

/**
 * @param {{encodedVideo:string, encodedExtra:string}} link
 */
export async function bestFile(req, res, { encodedVideo, encodedExtra }) {
  const video = decodeVideo(encodedVideo);
  let extra = '';
  try {
    extra = Buffer.from(String(encodedExtra), 'base64url').toString('utf8');
  } catch {
    extra = '';
  }
  if (!video || extra.length > 4_000) return sendText(res, 400, 'bad subtitle reference');
  // A HEAD probe must not start a held download.
  if (req.method === 'HEAD') return sendSrt(res, '', { 'Cache-Control': 'no-store' });

  res.writeHead(200, HELD_HEADERS);
  res.write('\n');
  const keepAlive = setInterval(() => res.write('\n'), config.keepAliveMs);
  res.on('close', () => clearInterval(keepAlive));
  const startedAt = Date.now();
  const deadline = startedAt + config.holdTimeoutMs;

  try {
    const chosen = await withTimeout(choose(video, extra, deadline), config.holdTimeoutMs);
    if (!chosen) throw new Error('nothing to offer');
    logEvent('best', {
      videoId: video.videoId,
      how: chosen.how,
      ...(chosen.peak ? { peak: Number(chosen.peak.toFixed(3)) } : {}),
      ms: Date.now() - startedAt,
    });
    res.end(chosen.srt);
  } catch (error) {
    logEvent('best-failed', { videoId: video.videoId, error: error.message });
    res.end(noticeSrt(target.strings.failedNotice, { rtl: target.rtl }));
  } finally {
    clearInterval(keepAlive);
  }
}
