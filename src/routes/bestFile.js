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
import { EMBEDDED_PREFIX, embeddedSource } from '../sources/downloadSource.js';
import { planSubtitles } from '../sync/plan.js';
import { fitFor } from '../sync/fitFor.js';
import { fetchSubtitleText } from '../sync/fetchText.js';
import { MIN_FIT, applyFit, fitFiles, isIdentity } from '../sync/fit.js';
import { currentTrack, getTrack, isPartialTrack, requestFullTrack, trackGrowing, trackKeyFor, waitForMore, waitForTrack } from '../embedded/store.js';
import { ensureTranslation, getCachedTranslation } from '../jobs/translationJobs.js';
import { appendNotice, noticeSrt } from '../srt/build.js';
import { logEvent } from '../util/log.js';
import { withFit } from './fittedFile.js';

// How long the viewer may be kept without a subtitle while the file's own
// track is read. Since 05.12.2026 the helper reads only the opening minutes
// (the player downloads them first anyway), seconds instead of the minute or
// two a whole file took. After this the best other subtitle is served now,
// and the in-sync one is ready the next time.
const TRACK_WAIT_MS = 45_000;
// What is kept of the hold for translating the track (10-50 s seen).
const TRANSLATE_RESERVE_MS = 45_000;
const CHECK_EXISTING = 4;
const HELD_HEADERS = { ...CORS, 'Content-Type': SRT_TYPE, 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' };

const CHECK_SOURCES = 3;
// A step of the opening (2 or 4 minutes read) is used at once only on a clear
// fit: the same release scores 0.50-0.86, while 3 minutes of another release
// gave wrong shifts at 0.33-0.38 (05.12.2026). Otherwise the next step is awaited.
const EARLY_PEAK = 0.5;
const EARLY_LINES = 25;

/** Downloads subtitle files once (while the helper reads); failures are left out. */
const loadAll = (items) =>
  Promise.all(
    items.map(async (item, order) => {
      try {
        return { item, order, text: await fetchSubtitleText(item.url, { timeoutMs: 8_000 }) };
      } catch {
        return null;
      }
    }),
  ).then((list) => list.filter(Boolean));

/** The best Hebrew file fitted onto a reference (the file's own track, or an English file moved onto it). */
function humanOn(ref, humans) {
  const tried = humans.map((h) => ({ ...h, fit: fitFiles(ref, h.text) })).filter((t) => t.fit.peak >= MIN_FIT);
  if (!tried.length) return null;
  const best = Math.max(...tried.map((t) => t.fit.peak));
  // Within 0.05 of the best fit the better release name (earlier) wins.
  const pick = tried.filter((t) => t.fit.peak >= best - 0.05).sort((a, b) => a.order - b.order)[0];
  return { srt: isIdentity(pick.fit) ? pick.text : applyFit(pick.text, pick.fit), peak: pick.fit.peak };
}

/** The English site file (a translation source) that best fits the track, with its times moved onto the file. */
function sourceOn(track, sources) {
  const tried = sources
    .map((s) => ({ ...s, fit: fitFiles(track, s.text) }))
    .filter((t) => t.fit.peak >= MIN_FIT)
    .sort((a, b) => b.fit.peak - a.fit.peak);
  if (!tried.length) return null;
  const best = tried[0];
  return { source: best.item, fit: best.fit, text: isIdentity(best.fit) ? best.text : applyFit(best.text, best.fit) };
}

/**
 * What fits a track read from the opening minutes of the file: a Hebrew file
 * fitted on it, or else an English site file fitted on it (a few dozen lines:
 * a right Hebrew file can score just under MIN_FIT on them, 05.12.2026, while
 * the English file moved onto them is a whole-length reference).
 */
function fitOnOpening(track, humans, sources) {
  const human = humanOn(track, humans);
  if (human) return { human, confidence: human.peak };
  const bridge = sourceOn(track, sources);
  return bridge ? { bridge, confidence: bridge.fit.peak } : null;
}

const lineCount = (srt) => (srt.match(/-->/g) || []).length;

/**
 * A translation already made (the next episode is translated ahead, review
 * 05.12.2026) of an English site file that fits the file's track, moved onto
 * it - so the same episode is not translated a second time from another text.
 */
async function translatedOnTrack(track, sources) {
  let best = null;
  for (const s of sources) {
    const stored = await getCachedTranslation(s.item).catch(() => null);
    if (!stored?.srt) continue;
    const fit = fitFiles(track, s.text);
    if (fit.peak >= MIN_FIT && (!best || fit.peak > best.fit.peak)) best = { srt: stored.srt, fit };
  }
  return best ? { srt: withFit(best.srt, { fit: best.fit }), peak: best.fit.peak } : null;
}


async function choose(video, extra, deadline) {
  const file = readExtra(extra);
  const found = await findSubtitles({ ...video, extra });

  const key = trackKeyFor(file);
  const wait = Math.max(0, Math.min(TRACK_WAIT_MS, deadline - Date.now() - TRANSLATE_RESERVE_MS));
  const until = Date.now() + wait;
  // The candidates are downloaded while the helper reads, so the fit is made
  // the moment the track (or its first step) arrives.
  const planned = planSubtitles(found, { codes: target.codes });
  const humans = key ? loadAll(rankExisting(found.available, found.extra, { codes: target.codes, release: file.release }).slice(0, CHECK_EXISTING)) : null;
  const sources = key ? planned.then((plan) => loadAll(plan.sources.slice(0, CHECK_SOURCES))) : null;
  let track = key ? await waitForTrack(key, wait) : null;

  if (track && !(await isPartialTrack(key))) {
    const human = humanOn(track, await humans);
    if (human) return { how: 'human-on-file-track', srt: human.srt, peak: human.peak };
    const ready = await translatedOnTrack(track, await sources);
    if (ready) return { how: 'stored-translation-on-file-track', srt: ready.srt, peak: ready.peak };
    const { srt } = await ensureTranslation(embeddedSource(key, track), { priority: 'interactive', video });
    return { how: 'translated-file-track', srt };
  }

  // The opening minutes of the file, possibly still arriving in steps. A step
  // is used only on a clear fit; otherwise only the complete opening decides
  // (a weaker fit on two minutes can be a wrong one).
  let best = null;
  let early = false;
  let complete = false; // the whole opening was read
  if (track) {
    const [humanList, sourceList] = await Promise.all([humans, sources]);
    for (;;) {
      // The track as it is now: steps may have come in while the candidates
      // downloaded. Gone = the read stopped and its steps were dropped: an
      // earlier step is not used (a weak fit on it was never accepted).
      const now = currentTrack(key);
      if (!now.srt) break;
      const text = now.srt;
      const result = fitOnOpening(text, humanList, sourceList);
      if (!now.growing) {
        best = result;
        complete = true;
        break;
      }
      if (result && result.confidence >= EARLY_PEAK && lineCount(text) >= EARLY_LINES) {
        best = result;
        early = true;
        break;
      }
      const more = await waitForMore(key, until - Date.now());
      // Nothing more in time: the read may have ended in the meantime (then
      // its complete opening is fitted), or it stopped / took too long.
      if (!more && (trackGrowing(key) || !currentTrack(key).srt || Date.now() >= until)) break;
      track = more || track;
    }
  }

  if (best?.human) return { how: 'human-on-file-track', srt: best.human.srt, peak: best.human.peak, early };
  if (best?.bridge) {
    const onBridge = humanOn(best.bridge.text, await humans);
    if (onBridge) return { how: 'human-on-source-on-file-track', srt: onBridge.srt, peak: onBridge.peak, early };
    const opening = currentTrack(key).srt;
    const ready = opening ? await translatedOnTrack(opening, await sources) : null;
    if (ready) return { how: 'stored-translation-on-file-track', srt: ready.srt, peak: ready.peak, early };
    const { srt } = await ensureTranslation(best.bridge.source, { priority: 'interactive', video });
    return { how: 'translated-on-file-track', srt: withFit(srt, { fit: best.bridge.fit }), peak: best.bridge.fit.peak, early };
  }
  // The opening was read and nothing fits it: the helper reads the whole
  // track (at the pace of playback), translated the next time this file opens.
  const plan = await planned;
  if (complete) requestFullTrack(key, file);
  // Nothing anywhere to fit or translate (05.12.2026: Blackadder II has no
  // file on the sites), only the file's own English: its opening is
  // translated now, in sync by nature, with a note where it ends.
  if (complete && !plan.existing.length && !plan.sources.length) {
    const opening = await getTrack(key);
    const lines = lineCount(opening || '');
    if (lines) {
      const { srt } = await ensureTranslation({ url: `${EMBEDDED_PREFIX}${key}#opening-${lines}`, lang: 'eng' }, { priority: 'interactive', video });
      return { how: 'translated-file-opening', srt: appendNotice(srt, target.strings.openingNotice, { rtl: target.rtl, afterMs: lastEndMs(opening) }) };
    }
  }
  return choosePlan(plan, video);
}

/** End time (ms) of the last line of an SRT text. */
function lastEndMs(srt) {
  let last = 0;
  for (const m of srt.matchAll(/-->\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})/g)) {
    last = Math.max(last, ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4].padEnd(3, '0')));
  }
  return last;
}

/**
 * The same choice the list makes, without the file's own track. A file that
 * cannot be downloaded right now is passed over for the next one (05.12.2026:
 * the first Hebrew file of Inception answered HTTP 502 and the viewer got a
 * failure notice although other Hebrew files and a translation were there).
 */
async function choosePlan(plan, video) {
  if (!plan.aiFirst) {
    for (const human of plan.existing.slice(0, CHECK_EXISTING)) {
      try {
        if (human.fitted && plan.reference) {
          const result = await fitFor(plan.reference.url, human.url, { timeoutMs: 15_000 });
          return { how: 'human-fitted', srt: withFit(result.candidateText, result) };
        }
        return { how: 'human', srt: await fetchSubtitleText(human.url, { timeoutMs: 15_000 }) };
      } catch (error) {
        logEvent('best-skipped', { videoId: video.videoId, error: error.message });
      }
    }
  }
  for (const source of plan.sources.slice(0, CHECK_SOURCES)) {
    try {
      const [{ srt }, fitted] = await Promise.all([
        ensureTranslation(source, { priority: 'interactive', video }),
        source.ref ? fitFor(source.ref, source.url, { timeoutMs: 15_000 }).catch(() => null) : null,
      ]);
      return { how: 'translated', srt: withFit(srt, fitted) };
    } catch (error) {
      logEvent('best-skipped', { videoId: video.videoId, error: error.message });
    }
  }
  // The machine translation came first but could not be made: an existing file still beats a notice.
  if (plan.aiFirst) {
    for (const human of plan.existing.slice(0, CHECK_EXISTING)) {
      try {
        return { how: 'human', srt: await fetchSubtitleText(human.url, { timeoutMs: 15_000 }) };
      } catch (error) {
        logEvent('best-skipped', { videoId: video.videoId, error: error.message });
      }
    }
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
      ...(chosen.early ? { early: true } : {}),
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
