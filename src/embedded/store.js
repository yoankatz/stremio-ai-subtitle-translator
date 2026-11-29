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
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { logEvent } from '../util/log.js';

const PENDING_TTL_MS = 15 * 60 * 1000;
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
  if (!known || (known.status !== 'ready' && Date.now() - known.at > PENDING_TTL_MS)) {
    const size = validSize(file.videoSize) ? String(file.videoSize) : null;
    pending.set(key, { filename: file.filename || null, size, videoId, at: Date.now(), status: 'waiting', missedBy: new Set() });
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
    if (now - item.at > PENDING_TTL_MS) pending.delete(key);
    else if (item.status === 'waiting' && !item.missedBy?.has(helperId)) out.push({ key, filename: item.filename, size: item.size || null });
  }
  return out;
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

  const base = { filename, size: known?.size || null, videoId: known?.videoId || null, at: known?.at || Date.now(), missedBy: known?.missedBy || new Set() };

  const helper = helperName(report.helper);

  // The helper started reading a big file: keep waiting for it.
  if (report.status === 'reading') {
    pending.set(key, { ...base, status: 'reading', readingBy: helper });
    return { ok: true, requested };
  }

  if (report.status !== 'ready' || typeof report.srt !== 'string' || !report.srt.includes('-->')) {
    // Another helper is reading the file: this one not having it changes nothing.
    if (known?.status === 'reading' && known.readingBy !== helper) return { ok: true, requested };
    // One helper not having the file says nothing while another one may: the
    // file is given up only when every running helper has said so.
    base.missedBy.add(helper);
    if (aliveHelpers().some((id) => !base.missedBy.has(id))) {
      pending.set(key, { ...base, status: 'waiting' });
      return { ok: true, requested };
    }
    pending.set(key, { ...base, status: report.status === 'failed' ? 'failed' : 'not-found' });
    logEvent('embedded-missing', { file: filename, status: report.status, reason: report.reason || null });
    settle(key, null);
    return { ok: true, requested };
  }

  // Stored under every name the player may use for this file: its name and
  // its size (one player sends the name, another only the size).
  const keys = new Set([key]);
  if (report.filename) keys.add(fileKey(report.filename));
  if (validSize(report.size)) keys.add(sizeKey(report.size));
  for (const k of keys) {
    memory.set(k, report.srt);
    try {
      await mkdir(dir(), { recursive: true });
      const temp = `${fileFor(k)}.${process.pid}.tmp`;
      await writeFile(temp, report.srt, 'utf8');
      await rename(temp, fileFor(k));
    } catch (error) {
      logEvent('embedded-store-error', { error: error.message });
    }
    const item = pending.get(k);
    pending.set(k, { filename: item?.filename || filename, size: item?.size || null, videoId: item?.videoId || known?.videoId || null, at: item?.at || Date.now(), status: 'ready' });
    settle(k, report.srt);
  }
  while (memory.size > MAX_MEMORY) memory.delete(memory.keys().next().value);
  logEvent('embedded-ready', { file: filename, size: report.size || null, bytes: Buffer.byteLength(report.srt), requested });
  return { ok: true, requested };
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
  if (Date.now() - item.at > PICKUP_MS) return false;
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
