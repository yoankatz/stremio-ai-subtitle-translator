// Serves a subtitle that already exists in the target language (from
// OpenSubtitles, Wizdom, Ktuvit), on the played file's timing.
//
// The file is passed on as it is unless the timing check is sure it belongs
// elsewhere (sync/existingVerdict.js): then it is moved onto the played
// file's timing. Whatever goes wrong, the viewer gets the file as published -
// never less than going to the site directly would give.

import { CORS, sendSrt, sendText } from '../http/respond.js';
import { holdOpen, within } from '../http/held.js';
import { decodeExisting } from '../sources/existingRef.js';
import { decodeExtra, decodeVideo } from '../sources/sourceRef.js';
import { fetchText } from '../sources/fileCache.js';
import { listAvailable } from '../sources/listings.js';
import { timingPlan } from '../sync/timingPlan.js';
import { existingVerdict } from '../sync/existingVerdict.js';
import { describeFit, retimeSrt } from '../sync/retime.js';
import { MIN_LINES } from '../sync/usable.js';
import { logEvent } from '../util/log.js';

// A translation has nothing to show until it is made; an existing file does.
// So the wait for the check is shorter than a translation's (subtitleFile.js):
// when the subtitle host is slow (first checks took 16-29 s on the server,
// 18.12.2026), the viewer gets the file as published - what they got before
// the check. Only a played file the site recognised (a hash match) is worth a
// longer wait: without one, every Hebrew file measured had a sibling and
// stayed as it was, so waiting would only delay the same file.
const QUICK_MS = 2_500;
const HELD_MS = 8_000;
const DONE_ALREADY_MS = 300; // without a hash match: a check already done is still used
const KNOWN_MS = 1_500;
const FETCH_MS = 5_000;
const UNKNOWN = { state: 'unknown', fit: undefined, settled: false };

const cueCount = (srt) => (srt.match(/-->/g) || []).length;

/** The text to serve for a verdict. A move that would lose the file's lines (not SRT) is not made. */
export function textFor(text, verdict) {
  if (verdict.state !== 'moved') return text;
  const moved = retimeSrt(text, verdict.fit);
  return cueCount(moved) >= Math.max(MIN_LINES, cueCount(text) * 0.9) ? moved : text;
}

const cacheFor = (verdict) => `public, max-age=${verdict.settled ? 86_400 : 300}`;

function logVerdict(video, verdict) {
  if (verdict.state === 'moved' || verdict.state === 'no-fit') {
    logEvent('existing-timing', { videoId: video.videoId, state: verdict.state, timing: verdict.fit ? describeFit(verdict.fit) : '-' });
  }
}

/**
 * Whether the site recognised the played file, so a move is likely and worth
 * waiting for. The list asked a moment ago, so the answer is normally cached;
 * when it is not, the file is not kept waiting for it.
 */
async function playedFileKnown(video, extra) {
  try {
    const listed = await within(listAvailable({ type: video.type, videoId: video.videoId, extra }), KNOWN_MS);
    return listed.done && listed.value.some((s) => s.m === 'h');
  } catch {
    return false;
  }
}

/** The site itself, when this server could not get the file. */
function sendToSite(res, url) {
  res.writeHead(302, { ...CORS, Location: url, 'Cache-Control': 'no-store' });
  res.end();
}

/**
 * @param {{encodedUrl:string, lang:string, encodedVideo:string, encodedExtra?:string}} link
 */
export async function existingFile(req, res, { encodedUrl, lang, encodedVideo, encodedExtra }) {
  const file = decodeExisting(encodedUrl, lang);
  const video = decodeVideo(encodedVideo);
  if (!file || !video) return sendText(res, 400, 'bad subtitle reference');
  if (req.method === 'HEAD') return sendSrt(res, '', { 'Cache-Control': 'no-store' });

  const extra = decodeExtra(encodedExtra);
  const known = playedFileKnown(video, extra);

  // Nothing has been sent yet, and the player allows about 10 s for the
  // headers: a site this slow is left to the player itself.
  const fetched = await within(
    fetchText(file.url, { lang: file.lang, urgent: true }).then((text) => ({ text }), (error) => ({ error })),
    FETCH_MS,
  );
  if (!fetched.done || fetched.value.error) {
    const error = fetched.done ? fetched.value.error.message.replace(/https?:\S+/g, '') : 'slow';
    logEvent('existing-failed', { videoId: video.videoId, error });
    return sendToSite(res, file.url);
  }
  const { text } = fetched.value;

  const verdict = timingPlan(video, extra)
    .then((plan) => existingVerdict(plan, file))
    .catch(() => UNKNOWN);

  const moveLikely = await known;
  const quick = await within(verdict, moveLikely ? QUICK_MS : DONE_ALREADY_MS);
  if (quick.done) {
    logVerdict(video, quick.value);
    return sendSrt(res, textFor(text, quick.value), { 'Cache-Control': cacheFor(quick.value) });
  }
  // Not decided yet: as published now, unless a move is likely. Kept only
  // briefly, so the next fetch gets the decision.
  if (!moveLikely) return sendSrt(res, text, { 'Cache-Control': cacheFor(UNKNOWN) });

  const stopTrickle = holdOpen(res);
  try {
    const settled = await within(verdict, HELD_MS);
    const value = settled.done ? settled.value : UNKNOWN;
    logVerdict(video, value);
    res.end(textFor(text, value));
  } finally {
    stopTrickle();
  }
}
