// The device helper's two calls (helper/embedded-helper.mjs):
//   GET  /<secret>/embedded/pending   which played files to read
//   POST /<secret>/embedded/<key>     the English track of one file (or "none")

import { sendJson, sendText } from '../http/respond.js';
import { BodyError, readJsonBody } from '../http/readBody.js';
import { KEY, pendingForHelper, receiveTrack, videoIdOf } from '../embedded/store.js';
import { embeddedSource } from '../sources/downloadSource.js';
import { warmTranslation } from '../jobs/translationJobs.js';
import { noteNextFile } from '../jobs/pretranslateNext.js';
import { logEvent } from '../util/log.js';

const BODY_LIMIT = 3 * 1024 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' };

/** ?helper=<id> names the helper asking, so each one gets only what it has not ruled out. */
export const embeddedPending = (req, res) => {
  const helperId = new URL(req.url, 'http://local').searchParams.get('helper') || 'default';
  return sendJson(res, 200, { pending: pendingForHelper(helperId) }, NO_STORE);
};

export async function embeddedUpload(req, res, key) {
  if (!KEY.test(key)) return sendText(res, 400, 'bad key');
  let body;
  try {
    body = await readJsonBody(req, BODY_LIMIT);
  } catch (error) {
    if (error instanceof BodyError) return sendText(res, 400, error.message);
    throw error;
  }
  // The name of the next episode's file in the same torrent (for translating it ahead).
  if (body?.status === 'next') {
    const videoId = videoIdOf(key);
    if (videoId && typeof body.filename === 'string') noteNextFile(videoId, body.filename.slice(0, 400));
    return sendJson(res, 200, { ok: true }, NO_STORE);
  }
  const { ok, requested, partial, full } = await receiveTrack(key, body || {});
  if (!ok) return sendText(res, 404, 'not asked for');
  // A whole track read ahead of time (the next episode), or read because
  // nothing fits the file, is translated now, so the file opens with its
  // Hebrew ready. The opening minutes of a file alone are never translated.
  if ((!requested || full) && !partial && body?.status === 'ready') {
    warmTranslation(embeddedSource(key, body.srt)).catch((error) => logEvent('warm-failed', { error: error.message }));
  }
  return sendJson(res, 200, { ok: true }, NO_STORE);
}
