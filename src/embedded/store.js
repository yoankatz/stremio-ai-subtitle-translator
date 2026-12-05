// English subtitle tracks taken from inside the very file being played.
//
// Online subtitle files are often made for another release and drift (One
// Piece 385 on 29.11.2026: the only online English file ran 14 s early). The
// played file itself usually carries a correctly timed English track, but
// it lives on the viewer's device. A small helper on that device
// (helper/embedded-helper.mjs) asks which files were just opened, reads
// their English track through Stremio's local streaming server and uploads
// it here. Kept per file name; the file name is what Stremio sends.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { logEvent } from '../util/log.js';

const PENDING_TTL_MS = 15 * 60 * 1000;
// A file opened again after this long is asked for again.
const REOPEN_MS = 30_000;
const HELPER_ALIVE_MS = 20_000;
const MAX_MEMORY = 50;

const pending = new Map(); // key -> { filename, size, videoId, at, status, missedBy:Set }
const memory = new Map(); // key -> srt
const waiters = new Map(); // key -> Set<resolve>
// Several helpers may run at once (the home computer, a TV box): id -> last poll.
const helpers = new Map();

/** A helper's id as sent by the helper ("pc", "tv-living-room"...), made safe. */
const helperName = (id) => String(id || 'default').replace(/[^\w.-]/g, '').slice(0, 64) || 'default';

const aliveHelpers = () => {
  const now = Date.now();
  return [...helpers].filter(([, at]) => now - at < HELPER_ALIVE_MS).map(([id]) => id);
};

const dir = () => path.join(config.cacheDir, 'embedded');
const fileFor = (key) => path.join(dir(), `${key}.srt`);
// Helpers read only the opening minutes of a file (enough to fit a subtitle
// onto it, 05.12.2026). Such a track is marked partial: it is never translated
// on its own, and a whole track read later replaces it.
const partialMark = (key) => path.join(dir(), `${key}.partial`);
// What the stored track of a key is, set before any file is written, so a
// request never sees the opening as a whole track (it would be translated and
// kept as if it were the whole file).
const kinds = new Map(); // key -> 'partial' | 'whole'
// Steps of a read still under way (memory only, never on disk), with every
// name the file goes by, so a stopped read is dropped under all of them.
const interim = new Map(); // key -> { read, group:Set<key> }
// The read that last finished for a key: a step of it arriving late is ignored.
const finished = new Map(); // key -> read id
const MAX_FINISHED = 500;
// A helper still looking for the file in its player (the torrent can open a
// few seconds after the player asks): the request is held this long for it.
const LOOK_MS = 20_000;

export const KEY = /^[a-f0-9]{24}$/;

/** Stable key for a played file name. */
export const fileKey = (filename) => createHash('sha1').update(String(filename).trim().toLowerCase()).digest('hex').slice(0, 24);

/** Key for a file known only by its exact size in bytes (some players send no name). */
export const sizeKey = (size) => fileKey(`size:${size}`);

const validSize = (size) => /^\d{6,}$/.test(String(size ?? ''));

/**
 * The key for what the player said about the file: its name, or else its
 * exact size (Stremio sent only the size for a movie on 29.11.2026).
 * @param {{filename?:string, videoSize?:string|number}} file
 */
export const trackKeyFor = (file) => (file?.filename ? fileKey(file.filename) : validSize(file?.videoSize) ? sizeKey(file.videoSize) : null);

/** A helper polled recently, so asking for the track is worth a wait. */
export const helperAlive = () => aliveHelpers().length > 0;

function settle(key, value) {
  const set = waiters.get(key);
  if (!set) return;
  waiters.delete(key);
  for (const resolve of set) resolve(value);
}

/**
 * The player opened this file: the helper should look for its English track.
 * @param {{filename?:string, videoSize?:string|number}} file what Stremio sent
 */
export function requestTrack(file, videoId) {
  const key = trackKeyFor(file);
  if (!key) return null;
  const known = pending.get(key);
  // Opened again: a read that failed or was stopped (the viewer moved to
  // another file), helpers that did not have it then, or a request left
  // waiting, are all asked again. Not a file known to have no English track,
  // and not a read under way (the player asks for the list twice per opening).
  // A request for the whole track still open (it is read in the background,
  // long) is kept: the opening already stored must not replace it.
  const fullOpen = known?.full && ['waiting', 'reading'].includes(known.status);
  const again =
    known &&
    !known.noTrack &&
    !fullOpen &&
    (known.status === 'failed' || known.status === 'not-found' || (known.status === 'waiting' && Date.now() - known.at > REOPEN_MS));
  if (!known || again || (known.status !== 'ready' && Date.now() - known.at > PENDING_TTL_MS)) {
    const size = validSize(file.videoSize) ? String(file.videoSize) : null;
    // Already read (the episode was read ahead, or the server restarted and
    // forgot it): the helper is not asked to read the file again. The steps of
    // a read that never finished do not count.
    const stored = (memory.has(key) && !interim.has(key)) || existsSync(fileFor(key));
    pending.set(key, { filename: file.filename || null, size, videoId, at: Date.now(), status: stored ? 'ready' : 'waiting', missedBy: new Set() });
  }
  return key;
}

/**
 * What one helper should work on now: files still waiting that this helper
 * has not already said it cannot find.
 * @param {string} [helperId]
 */
export function pendingForHelper(id = 'default') {
  const now = Date.now();
  const helperId = helperName(id);
  helpers.set(helperId, now);
  const out = [];
  for (const [key, item] of pending) {
    if (now - item.at > PENDING_TTL_MS) {
      pending.delete(key);
      if (interim.has(key)) retire(key);
    } else if (item.status === 'waiting' && !item.missedBy?.has(helperId)) out.push({ key, filename: item.filename, size: item.size || null, ...(item.full ? { full: true } : {}) });
  }
  return out;
}

/**
 * Whether more of this track is still on its way: the helper sends the opening
 * minutes in steps (2, 4, then 6 minutes) so a clear fit can be used at once.
 */
export const trackGrowing = (key) => liveRead(key);

/** The track as it is right now (synchronous): its text and whether more is coming. */
export const currentTrack = (key) => ({ srt: memory.get(key) ?? null, growing: liveRead(key) });

/** Drops the steps of a read that stopped, under every name of the file, and wakes whoever waits. */
function retire(key) {
  const read = interim.get(key);
  for (const k of read?.group || [key]) {
    if (!interim.has(k)) continue;
    interim.delete(k);
    memory.delete(k);
    // No longer "being read" under any of its names: opening the file again
    // (by name or by size) asks for a new read instead of waiting for this one.
    if (pending.get(k)?.status === 'reading') pending.delete(k);
    settle(k, null);
  }
}

/** A read under way whose helper is still there; a read whose helper went away is dropped. */
function liveRead(key) {
  if (!interim.has(key)) return false;
  if (stillComing(pending.get(key))) return true;
  retire(key);
  return false;
}

/**
 * Waits for the next step of a track that is still being read.
 * @returns {Promise<string|null>} the longer track, or null (read ended, or `ms` passed)
 */
export function waitForMore(key, ms) {
  if (!liveRead(key) || ms <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    if (!waiters.has(key)) waiters.set(key, new Set());
    const set = waiters.get(key);
    const done = (v) => {
      clearTimeout(timer);
      set.delete(done);
      resolve(v || null);
    };
    const timer = setTimeout(() => done(null), ms);
    timer.unref?.();
    set.add(done);
  });
}

/** The video id the player asked for this file under, when known. */
export const videoIdOf = (key) => pending.get(key)?.videoId || null;

/** The stored track covers only the opening minutes of its file. */
export async function isPartialTrack(key) {
  if (!KEY.test(key)) return false;
  if (interim.has(key)) return true;
  if (kinds.has(key)) return kinds.get(key) === 'partial';
  try {
    await stat(partialMark(key));
    kinds.set(key, 'partial');
    return true;
  } catch {
    return false;
  }
}

/**
 * Asks the helpers to read this file's whole track (only its opening was read
 * and no Hebrew file fits it): the next time the file opens, its own track is
 * translated whole.
 */
export function requestFullTrack(key, file = {}) {
  if (!KEY.test(key)) return;
  const item = pending.get(key);
  if (item?.full && ['waiting', 'reading'].includes(item.status)) return;
  // The name comes from the player's request too: after a restart the server
  // no longer remembers it, and the helper finds the file by name.
  const filename = item?.filename || file.filename || null;
  const size = item?.size || (validSize(file.videoSize) ? String(file.videoSize) : null);
  pending.set(key, { filename, size, videoId: item?.videoId || null, at: Date.now(), status: 'waiting', full: true, missedBy: new Set() });
  logEvent('embedded-full-requested', { file: filename });
}

/** @returns {Promise<string|null>} the stored English track */
export async function getTrack(key) {
  if (!KEY.test(key)) return null;
  if (memory.has(key)) return memory.get(key);
  try {
    const srt = await readFile(fileFor(key), 'utf8');
    memory.set(key, srt);
    return srt;
  } catch {
    return null;
  }
}

/**
 * The helper's answer for one file.
 * @param {string} key
 * @param {{status:'reading'|'ready'|'not-found'|'failed', srt?:string, filename?:string, size?:string|number, reason?:string}} report
 * @returns {Promise<{ok:boolean, requested:boolean}>} requested = the player had asked for this file
 */
export async function receiveTrack(key, report) {
  if (!KEY.test(key)) return { ok: false, requested: false };
  const known = pending.get(key);
  // A file the server did not ask about is accepted only with its own name or
  // size (the helper reads the next episode ahead of time).
  const ownKey = (report.filename && fileKey(report.filename) === key) || (validSize(report.size) && sizeKey(report.size) === key);
  if (!known && !ownKey) return { ok: false, requested: false };
  const filename = known?.filename || report.filename || null;
  const requested = Boolean(known);

  // full = the whole track was asked for: kept through every answer, or a
  // helper without the file would turn the request back into a plain one.
  const base = {
    filename,
    size: known?.size || null,
    videoId: known?.videoId || null,
    at: known?.at || Date.now(),
    missedBy: known?.missedBy || new Set(),
    ...(known?.full ? { full: true } : {}),
    ...(known?.lookingUntil ? { lookingUntil: known.lookingUntil } : {}),
    // "No English track in the file" from the helper that has it is final:
    // a later "not here" from another helper does not undo it.
    ...(known?.noTrack ? { noTrack: true } : {}),
  };

  const helper = helperName(report.helper);

  // The helper started reading a big file: keep waiting for it.
  if (report.status === 'reading') {
    pending.set(key, { ...base, status: 'reading', readingBy: helper });
    return { ok: true, requested };
  }

  // The helper is still looking for the file in its player: keep waiting a little.
  if (report.status === 'looking') {
    if (known && known.status === 'waiting') pending.set(key, { ...base, status: 'waiting', lookingUntil: Math.max(known.lookingUntil || 0, Date.now() + LOOK_MS) });
    return { ok: true, requested };
  }

  if (report.status !== 'ready' || typeof report.srt !== 'string' || !report.srt.includes('-->')) {
    // Another helper is reading the file: this one not having it changes nothing.
    if (known?.status === 'reading' && known.readingBy !== helper) return { ok: true, requested };
    // Already answered for good (no English track in the file): a later answer from another helper changes nothing.
    if (known?.noTrack && report.noTrack !== true) return { ok: true, requested };
    // A read that stopped part-way: its steps are not kept, under any name.
    if (interim.has(key)) retire(key);
    // One helper not having the file says nothing while another one may: the
    // file is given up only when every running helper has said so. But a
    // helper that has the file and found no English track in it gives the
    // final answer (the same file has no track anywhere): 05.12.2026 the
    // viewer waited 17 s more for helpers on other devices to say "not here".
    base.missedBy.add(helper);
    if (report.noTrack !== true && aliveHelpers().some((id) => !base.missedBy.has(id))) {
      pending.set(key, { ...base, status: 'waiting' });
      return { ok: true, requested };
    }
    pending.set(key, { ...base, status: report.status === 'failed' ? 'failed' : 'not-found', ...(report.noTrack === true ? { noTrack: true } : {}) });
    logEvent('embedded-missing', { file: filename, status: report.status, reason: report.reason || null });
    settle(key, null);
    return { ok: true, requested };
  }

  // Stored under every name the player may use for this file: its name and
  // its size (one player sends the name, another only the size).
  const partial = report.partial === true;
  // A step of a read still under way (the opening 2 or 4 minutes): handed to
  // whoever waits, kept in memory only, more follows.
  const step = partial && report.final === false;
  const read = typeof report.read === 'string' ? report.read.slice(0, 40) : null;
  // A step that arrives after its read finished (uploads can overtake each other).
  if (step && read && finished.get(key) === read) return { ok: true, requested, partial: true };
  const keys = new Set([key]);
  if (report.filename) keys.add(fileKey(report.filename));
  if (validSize(report.size)) keys.add(sizeKey(report.size));

  // 1. A whole track already here is better than the opening minutes; and a
  // step never replaces a read that is already complete, or another read
  // under way (a second helper reading the same file: the first one wins).
  const keepWhole = new Map();
  const skip = new Set();
  for (const k of keys) {
    const running = interim.get(k);
    if (step) {
      if (running ? running.read !== read : memory.has(k) || kinds.has(k) || existsSync(fileFor(k))) skip.add(k);
      continue;
    }
    if (!partial || running) continue;
    const have = await getTrack(k);
    if (have && !(await isPartialTrack(k))) keepWhole.set(k, have);
  }
  if (step && skip.size === keys.size) return { ok: true, requested, partial: true };

  // 2. The new state, all at once (no waiting in between).
  const kept = keepWhole.size > 0;
  const toWrite = [];
  for (const k of keys) {
    const item = pending.get(k);
    if (keepWhole.has(k)) {
      if (item) pending.set(k, { ...item, status: 'ready' });
      settle(k, keepWhole.get(k));
      continue;
    }
    if (step) {
      if (skip.has(k)) continue;
      memory.set(k, report.srt);
      interim.set(k, { read, group: keys });
      pending.set(k, { filename: item?.filename || filename, size: item?.size || null, videoId: item?.videoId || known?.videoId || null, at: item?.at || Date.now(), status: 'reading', readingBy: helper, missedBy: item?.missedBy || new Set(), ...(item?.full ? { full: true } : {}) });
      settle(k, report.srt);
      continue;
    }
    interim.delete(k);
    kinds.set(k, partial ? 'partial' : 'whole');
    memory.set(k, report.srt);
    if (read) finished.set(k, read);
    toWrite.push(k);
    // The opening arriving while the whole track is asked for leaves that request open.
    if (partial && item?.full) pending.set(k, { ...item, status: 'waiting', missedBy: new Set() });
    else pending.set(k, { filename: item?.filename || filename, size: item?.size || null, videoId: item?.videoId || known?.videoId || null, at: item?.at || Date.now(), status: 'ready' });
    settle(k, report.srt);
  }
  while (finished.size > MAX_FINISHED) finished.delete(finished.keys().next().value);

  // 3. Kept on disk (the state above is already in force).
  for (const k of toWrite) {
    try {
      await mkdir(dir(), { recursive: true });
      const temp = `${fileFor(k)}.${process.pid}.tmp`;
      await writeFile(temp, report.srt, 'utf8');
      await rename(temp, fileFor(k));
      if (partial) await writeFile(partialMark(k), '', 'utf8');
      else await rm(partialMark(k), { force: true });
    } catch (error) {
      logEvent('embedded-store-error', { error: error.message });
    }
  }
  while (memory.size > MAX_MEMORY) {
    const oldest = memory.keys().next().value;
    memory.delete(oldest);
    interim.delete(oldest);
  }
  logEvent(step ? 'embedded-step' : 'embedded-ready', { file: filename, size: report.size || null, bytes: Buffer.byteLength(report.srt), requested, ...(partial ? { partial: true } : {}), ...(kept ? { keptWhole: true } : {}) });
  // full = the whole track was asked for because nothing fits the file's
  // opening: it is the file's only way to Hebrew, worth translating now.
  return { ok: true, requested, ...(partial ? { partial: true } : {}), ...(!partial && !step && known?.full ? { full: true } : {}) };
}

// No helper took the file within this time: it is not coming (seen 29.11.2026:
// a stopped helper kept a request waiting two minutes, and the viewer saw no subtitle).
const PICKUP_MS = 10_000;
const RECHECK_MS = 1_000;

/** Whether waiting for this file can still bring its track. */
function stillComing(item) {
  if (!item || !['waiting', 'reading'].includes(item.status)) return false;
  const alive = aliveHelpers();
  if (item.status === 'reading') return alive.includes(item.readingBy);
  if (Date.now() - item.at > PICKUP_MS && !(item.lookingUntil > Date.now())) return false;
  return alive.some((id) => !item.missedBy?.has(id));
}

/**
 * Waits for the helpers' answer, at most `ms`. Returns at once when the
 * track is already here, and as soon as it is clear it will not come: every
 * running helper said it has no such file, no helper took the file within
 * PICKUP_MS, or the helper reading it stopped.
 * @returns {Promise<string|null>}
 */
export async function waitForTrack(key, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    const have = await getTrack(key);
    if (have) return have;
    // The track may have arrived while the disk was being read (it is in
    // memory the moment it arrives, on disk a moment later).
    if (memory.has(key)) return memory.get(key);
    if (!stillComing(pending.get(key)) || Date.now() >= deadline) return null;
    const value = await new Promise((resolve) => {
      if (!waiters.has(key)) waiters.set(key, new Set());
      const set = waiters.get(key);
      const done = (v) => {
        clearTimeout(timer);
        set.delete(done);
        resolve(v);
      };
      const timer = setTimeout(() => done(undefined), Math.min(RECHECK_MS, Math.max(0, deadline - Date.now())));
      timer.unref?.();
      set.add(done);
    });
    if (value) return value;
    if (value === null) return null; // settled: the helpers gave up on it
  }
}
