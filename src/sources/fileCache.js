// Subtitle files downloaded for one video are needed several times within a
// minute: to check timing, as gender hints, and as the translation source.
// They are fetched once and kept briefly. Downloads go out a few at a time
// per site: the subtitle host answers 429 to bursts. A file a player is
// waiting for goes to the front of its site's queue - on the server, the
// first open of a title queued some twenty downloads for its timing check,
// and the Hebrew file the player had asked for waited behind them for more
// than five seconds (18.12.2026).

import { fetchWithTimeout, sleep } from '../util/fetchWithTimeout.js';
import { createSemaphore } from '../util/semaphore.js';
import { decodeSubtitleBytes } from '../srt/decodeBytes.js';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 120;
const TTL_MS = 30 * 60 * 1000;
const RETRY_DELAY_MS = 1_500;

const PER_SITE = 3;
const limiters = new Map(); // host name -> semaphore
const cache = new Map(); // url -> { at, text }
const inFlight = new Map(); // url -> { job: Promise<string>, started: boolean }
const downloading = new Map(); // url -> the network download running now

/** Each site has its own queue: one busy site does not hold up another. */
function limiterFor(url) {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // an unusable address fails in fetch, in the shared queue below
  }
  if (!limiters.has(host)) limiters.set(host, createSemaphore(PER_SITE));
  return limiters.get(host);
}

/**
 * A download that came back with an answer the addon will not use.
 * `permanent`: asking again will not help (the file was removed, OpenSubtitles'
 * 469, too large). Otherwise the subtitle host was only busy or failing for
 * the moment (429, 5xx - its 520 was seen to pass within a minute).
 */
export class FileError extends Error {
  constructor(message, { permanent = false } = {}) {
    super(message);
    this.permanent = permanent;
  }
}

/** True when a failed download is worth trying again later (timeouts included). */
export const isPassingFailure = (error) => !(error instanceof FileError && error.permanent);

function remember(url, text) {
  cache.delete(url);
  cache.set(url, { at: Date.now(), text });
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

/** The file's text if it was downloaded recently, else undefined. */
export function cachedText(url) {
  const hit = cache.get(url);
  return hit && Date.now() - hit.at < TTL_MS ? hit.text : undefined;
}

async function download(url, { timeoutMs, lang }) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchWithTimeout(url, { timeoutMs });
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_BYTES) throw new FileError('subtitle file too large', { permanent: true });
      return decodeSubtitleBytes(bytes, lang);
    }
    // 429 and 5xx pass; 4xx (removed file, OpenSubtitles' 469) will not.
    const passing = res.status === 429 || res.status >= 500;
    if (!passing || attempt >= 1) throw new FileError(`subtitle download HTTP ${res.status}`, { permanent: !passing });
    await sleep(RETRY_DELAY_MS);
  }
}

/** One network download per file at a time: a second caller joins the running one. */
function downloadOnce(url, options) {
  const running = downloading.get(url);
  if (running) return running;
  const job = download(url, options).finally(() => downloading.delete(url));
  downloading.set(url, job);
  return job;
}

function startDownload(url, { timeoutMs, lang, urgent }) {
  const entry = { started: false };
  const task = () => {
    entry.started = true;
    // Queued twice (see fetchText): the second turn finds the first's file,
    // or joins its download when that is still running.
    const hit = cachedText(url);
    return hit !== undefined ? Promise.resolve(hit) : downloadOnce(url, { timeoutMs, lang });
  };
  entry.job = limiterFor(url)(task, { priority: urgent ? 'high' : 'low' })
    .then((text) => (remember(url, text), text))
    .finally(() => {
      if (inFlight.get(url) === entry) inFlight.delete(url);
    });
  inFlight.set(url, entry);
  return entry.job;
}

/**
 * @param {string} url
 * @param {{timeoutMs?:number, lang?:string, urgent?:boolean}} [options]
 *   lang = the file's language, which says how to read a file that is not
 *   UTF-8 (src/srt/decodeBytes.js); urgent = a player is waiting for it
 * @returns {Promise<string>} the file's text; throws when it cannot be had
 */
export function fetchText(url, { timeoutMs = 8_000, lang, urgent = false } = {}) {
  const hit = cachedText(url);
  if (hit !== undefined) return Promise.resolve(hit);
  const pending = inFlight.get(url);
  // Join a download already under way, or one only queued when nobody waits.
  // A queued one that a player now waits for is queued again at the front.
  if (pending && (pending.started || !urgent)) return pending.job;
  return startDownload(url, { timeoutMs, lang, urgent });
}

/** Keeps a file that was fetched another way (the translation source). */
export const rememberText = remember;
