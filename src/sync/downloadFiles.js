// Downloads the listed subtitle files for the timing check and turns each
// into its line start times.
//
// A file that could not be had is marked with why: `gone` (removed, refused
// for good) has no say and that is final; `for-now` (the subtitle host was
// busy or failing, a timeout) might have changed the decision, so it is tried
// again a few times, and if it is still missing the plan says so (holdBack.js).

import { fetchText, isPassingFailure } from '../sources/fileCache.js';
import { parseSubtitles } from '../srt/parse.js';
import { srtTimeToMs } from '../srt/timeMs.js';
import { sleep } from '../util/fetchWithTimeout.js';

const DOWNLOAD_TIMEOUT_MS = 8_000;
// The host's 520s were seen to pass within a minute, and on the live server
// two of nine files were still missing 3 s after the first try (18.12.2026).
// The player waits up to 25 s for the check (subtitleFile.js), so the
// retries spread over about 12 s.
const RETRY_DELAYS_MS = [2_000, 4_000, 6_000];

const startsOf = (text) =>
  parseSubtitles(text)
    .map((cue) => srtTimeToMs(cue.start))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

/** A short, loggable reason (never a URL). */
const reasonOf = (error) => (error?.name === 'TimeoutError' ? 'timeout' : String(error?.message || error).replace(/https?:\S+/g, '').slice(0, 40));

/**
 * The language goes with the download: the text is kept for the translation
 * and for serving, and a file that is not UTF-8 is read by its language.
 * @returns {Promise<{starts:number[], missing?:'gone'|'for-now', reason?:string}>}
 */
async function fetchStarts(url, lang) {
  try {
    return { starts: startsOf(await fetchText(url, { timeoutMs: DOWNLOAD_TIMEOUT_MS, lang })), missing: undefined, reason: undefined };
  } catch (error) {
    return { starts: [], missing: isPassingFailure(error) ? 'for-now' : 'gone', reason: reasonOf(error) };
  }
}

/**
 * @param {Array<{url:string, lang:string, m?:string}>} listed
 * @returns {Promise<Array<{url:string, lang:string, hash:boolean, starts:number[], missing?:'gone'|'for-now', reason?:string}>>}
 */
export async function downloadFiles(listed) {
  const files = await Promise.all(
    listed.map(async (s) => ({ url: s.url, lang: s.lang, hash: s.m === 'h', ...(await fetchStarts(s.url, s.lang)) })),
  );

  for (const delay of RETRY_DELAYS_MS) {
    const retry = files.filter((f) => f.missing === 'for-now');
    if (!retry.length) break;
    await sleep(delay);
    const again = await Promise.all(retry.map((f) => fetchStarts(f.url, f.lang)));
    retry.forEach((file, i) => Object.assign(file, again[i]));
  }
  return files;
}
