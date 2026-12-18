// Serves the translated subtitle file.
//
// TV players download a subtitle once and keep whatever came back, so a
// "still translating" placeholder would stay on screen for the whole
// episode. Instead the request is held open until the real file is ready.
// Two things keep the player from giving up while it waits:
//   1. headers leave immediately (Stremio's own server allows 10 s for them);
//   2. a blank line is sent every couple of seconds, so no read timeout
//      fires. Blank lines before the first cue are valid in SRT.

import { config } from '../config.js';
import { target } from '../language/target.js';
import { CORS, SRT_TYPE, sendSrt, sendText } from '../http/respond.js';
import { decodeExtra, decodeSource, decodeVideo } from '../sources/sourceRef.js';
import { timingPlan } from '../sync/timingPlan.js';
import { isSettled, servingFor } from '../sync/serving.js';
import { describeFit, retimeSrt } from '../sync/retime.js';
import { isIdentity } from '../sync/fitTiming.js';
import { ensureTranslation, getCachedTranslation } from '../jobs/translationJobs.js';
import { needsUpgrade } from '../jobs/upgradePolicy.js';
import { noticeSrt } from '../srt/build.js';
import { logEvent } from '../util/log.js';

const HELD_HEADERS = {
  ...CORS,
  'Content-Type': SRT_TYPE,
  'Cache-Control': 'no-store',
  'X-Accel-Buffering': 'no', // ask reverse proxies not to buffer the trickle
};

// A file that is about to be made again must not sit in a client's cache for
// a day, or the better version would not be seen.
const cacheControlFor = (meta) => `public, max-age=${needsUpgrade(meta) ? 300 : 86_400}`;

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('translation timed out')), ms).unref())]);

// The timing check normally finished while the list was being shown. When it
// has not (a restart, a link opened later), the download waits for it - in
// held mode, so the player's 10-second header limit is never hit.
const PLAN_QUICK_MS = 2_500;
const PLAN_HELD_MS = 25_000;

/** Resolves to {done, value}: whether the promise settled within ms. */
const within = (promise, ms) =>
  Promise.race([promise.then((value) => ({ done: true, value })), new Promise((resolve) => setTimeout(() => resolve({ done: false }), ms).unref())]);

function logTiming(requested, serving, video) {
  if (serving.why === 'no-plan' || (serving.why === 'fits' && isIdentity(serving.fit))) return;
  logEvent('file-timing', { videoId: video?.videoId, decision: serving.why, source: serving.source.lang, timing: describeFit(serving.fit), replaced: serving.source.url !== requested.url });
}

async function holdUntilReady(res, requested, video, plan) {
  res.writeHead(200, HELD_HEADERS);
  res.write('\n'); // first byte now, so every proxy on the way flushes the headers

  const keepAlive = setInterval(() => res.write('\n'), config.keepAliveMs);
  res.on('close', () => clearInterval(keepAlive));

  try {
    const settled = await within(plan, PLAN_HELD_MS);
    const serving = servingFor(settled.done ? settled.value : null, requested);
    logTiming(requested, serving, video);
    const job = ensureTranslation(serving.source, { priority: 'interactive', video, fit: serving.fit });
    const { srt } = await withTimeout(job, config.holdTimeoutMs);
    res.end(retimeSrt(srt, serving.fit));
  } catch (error) {
    logEvent('file-failed', { error: error.message });
    // The viewer sees this as the only subtitle line, so it says what to do.
    res.end(noticeSrt(target.strings.failedNotice, { rtl: target.rtl }));
  } finally {
    clearInterval(keepAlive);
  }
}

/**
 * @param {{encodedSource:string, lang:string, encodedVideo?:string, encodedExtra?:string}} link
 *   lang is the SOURCE file's language. encodedVideo names the video the file
 *   belongs to: it lets a translation started from the link alone still get
 *   its context. encodedExtra describes the played file, for the timing
 *   check. Links issued before either existed do without.
 */
export async function subtitleFile(req, res, { encodedSource, lang, encodedVideo, encodedExtra }) {
  const requested = decodeSource(encodedSource, lang);
  if (!requested) return sendText(res, 400, 'bad subtitle reference');
  const video = encodedVideo ? decodeVideo(encodedVideo) : null;
  const plan = timingPlan(video, decodeExtra(encodedExtra));

  const quick = await within(plan, PLAN_QUICK_MS);
  if (quick.done) {
    const serving = servingFor(quick.value, requested);
    const cached = await getCachedTranslation(serving.source);
    if (cached) {
      logTiming(requested, serving, video);
      // Served without a complete timing check: the player must ask again soon.
      const cacheControl = !video || isSettled(quick.value, serving) || !config.syncCheck ? cacheControlFor(cached.meta) : 'public, max-age=300';
      return sendSrt(res, retimeSrt(cached.srt, serving.fit), { 'Cache-Control': cacheControl });
    }
  }

  // A HEAD probe must not start a held download.
  if (req.method === 'HEAD') return sendSrt(res, '', { 'Cache-Control': 'no-store' });
  return holdUntilReady(res, requested, video, plan);
}
