// Serves an existing subtitle file with its timing fitted onto a reference
// that matches the file being played (see src/sync/). The link carries both
// file addresses, so it keeps working after a restart.

import { sendSrt, sendText } from '../http/respond.js';
import { decodeFileUrl } from '../sources/sourceRef.js';
import { fitFor } from '../sync/fitFor.js';
import { fetchSubtitleText } from '../sync/fetchText.js';
import { MIN_FIT, applyFit, isIdentity } from '../sync/fit.js';
import { logEvent } from '../util/log.js';

const DOWNLOAD_TIMEOUT_MS = 15_000;

/** The translated or existing text with the fit applied, when the fit is trustworthy. */
export function withFit(text, result) {
  if (!result || result.fit.peak < MIN_FIT || isIdentity(result.fit)) return text;
  return applyFit(text, result.fit);
}

export const describeFit = (fit) => ({
  peak: Number(fit.peak.toFixed(3)),
  scale: Number(fit.scale.toFixed(4)),
  offsetMs: fit.offsetMs,
  cuts: fit.blocks.length,
});

/**
 * @param {{encodedFile:string, encodedRef:string}} link
 */
export async function fittedFile(req, res, { encodedFile, encodedRef }) {
  const fileUrl = decodeFileUrl(encodedFile);
  const refUrl = decodeFileUrl(encodedRef);
  if (!fileUrl || !refUrl) return sendText(res, 400, 'bad subtitle reference');

  try {
    const result = await fitFor(refUrl, fileUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    logEvent('fitted', { ...describeFit(result.fit), applied: result.fit.peak >= MIN_FIT && !isIdentity(result.fit) });
    return sendSrt(res, withFit(result.candidateText, result), { 'Cache-Control': 'public, max-age=86400' });
  } catch (error) {
    logEvent('fitted-failed', { error: error.message });
    // Without the reference the file as it is still beats no subtitle.
    try {
      return sendSrt(res, await fetchSubtitleText(fileUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS }), { 'Cache-Control': 'no-store' });
    } catch {
      return sendText(res, 502, 'subtitle source unavailable');
    }
  }
}
