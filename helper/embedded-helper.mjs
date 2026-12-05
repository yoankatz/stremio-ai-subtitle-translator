// Runs on the computer that plays the videos (started hidden at login).
//
// Online subtitle files are often made for another release and drift. The
// file being played usually carries a correctly timed English track inside
// it. This helper asks the subtitles server which files the player just
// opened, finds each one in Stremio's local streaming server, reads its
// English text track with ffmpeg and uploads it. The server then serves
// Hebrew that is in sync with exactly this file (src/embedded/, src/routes/bestFile.js).
// It also reads the next episode of the same torrent ahead of time.
//
// No dependencies. Settings come from a .env file (node --env-file=.env):
//   SERVER_URL     your addon server, e.g. https://subs.example.com (required)
//   ADDON_SECRET   the same secret as on the server (required)
//   STREMIO_DIR    where Stremio is installed; its bundled ffmpeg is used
//                  (Windows; found by itself in the usual places)
//   HELPER_READER  "js" on devices without ffmpeg (MKV only); Termux has ffmpeg
//   HELPER_LAN     "off" to read only what this device plays (default: also
//                  the other Stremio players on the home network)
//   HELPER_ID      a name for this device (default: its host name)
//   HELPER_READ_MINUTES  opening minutes read per file (default 6; 0 = whole)
//   HELPER_POLL    "stremio" on a phone: poll only while Stremio is open
//   HELPER_PREFETCH  "on" (default), "wifi" (phones) or "off": next episode
// See README, "Sync to the played file".

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assDialogueToSrt } from './ass-dialogue.mjs';
import { UnsupportedFile, readEnglishSubtitles } from './mkv-subs.mjs';

const SERVER = (process.env.SERVER_URL || '').trim().replace(/\/+$/, '');
const SECRET = (process.env.ADDON_SECRET || '').trim();
const LOCAL = (process.env.STREMIO_SERVER || 'http://127.0.0.1:11470').replace(/\/+$/, '');
// Other players at home (TV boxes) run their own Stremio streaming server on
// port 11470, open to the home network: the files they play are read from
// there, with nothing installed on them. Found by a scan of the local network.
const STREMIO_PORT = 11470;
const LAN_RESCAN_MS = 60_000;
// Stremio for Windows ships ffmpeg.exe and ffprobe.exe next to itself.
const STREMIO_DIRS = [
  process.env.STREMIO_DIR,
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Stremio'),
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Stremio'),
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Stremio'),
].filter(Boolean);
const tool = (name) => {
  const found = STREMIO_DIRS.map((dir) => path.join(dir, `${name}.exe`)).find((file) => existsSync(file));
  return found || name; // else from PATH
};
const FFMPEG = tool('ffmpeg');
const FFPROBE = tool('ffprobe');
// "js" on devices without ffmpeg: only MKV files are read (mkv-subs.mjs). TV boxes
// and phones get ffmpeg from Termux (`pkg install ffmpeg`) so MP4 files are read too.
const READER = (process.env.HELPER_READER || 'ffmpeg').toLowerCase();
// "off" where this device should only read what it plays itself (a TV box).
const SCAN_HOME = (process.env.HELPER_LAN || 'on').toLowerCase() !== 'off';
// "stremio" on a phone: ask the server only while Stremio's own streaming
// server runs here (the app is open), so a phone in a pocket spends no
// battery or data on polling. Default "always" (computer, TV boxes).
const POLL_ONLY_WHILE_STREMIO = (process.env.HELPER_POLL || 'always').toLowerCase() === 'stremio';
// "wifi" on a phone: read the next episode ahead only on Wi-Fi; on mobile
// data that is a whole extra episode pulled through the torrent. "on" / "off".
const PREFETCH = (process.env.HELPER_PREFETCH || 'on').toLowerCase();
const IDLE_CHECK_MS = 5_000;
// Only the opening minutes of the English track are read: the player downloads
// them first anyway, so the read takes seconds instead of pulling the whole file
// through the torrent (85 s for a 269 MB episode, 05.12.2026). Measured on three
// episodes: a fit from 5-8 minutes lands within ~2 s of the whole-file fit, from
// 3 minutes it can be a minute off. 0 = read the whole file.
const READ_MINUTES = Math.max(0, Number(process.env.HELPER_READ_MINUTES ?? 6) || 0);
const READ_UNTIL_MS = READ_MINUTES * 60_000;
// The player asks for subtitles as it opens the file; Stremio's server may list
// the torrent a moment later (05.12.2026 the helper gave up one second too soon).
const FIND_WAIT_MS = 15_000;
const FIND_RETRY_MS = 2_000;
// The opening is sent in steps, so the server can use a clear fit at once
// (the same release fits clearly after two minutes) instead of waiting for all six.
const STEP_MS = [2 * 60_000, 4 * 60_000];
// Reads nobody waits for (the next episode, a whole track for next time) go at
// the pace of playback (ffmpeg -re): a few chunks at a time, like the player,
// never a burst through the torrent while a video plays.

const POLL_MS = 2_000;
// The next episode is read once the current one has had time to buffer.
const PREFETCH_DELAY_MS = 90_000;
const REMEMBER_MS = 30 * 60 * 1000;
const TEXT_CODECS = new Set(['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);

const log = (kind, data = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), kind, ...data }));

if (!/^https?:\/\//.test(SERVER) || SECRET.length < 16) {
  log('settings-missing', { need: 'SERVER_URL and ADDON_SECRET (see the header of this file)' });
  process.exit(1);
}
const BASE = `${SERVER}/${SECRET}`;
// Which helper this is (the server waits for every running helper before giving up on a file).
const HELPER_ID = (process.env.HELPER_ID || os.hostname() || 'helper').replace(/[^\w.-]/g, '').slice(0, 64) || 'helper';

/** Same key as the server's src/embedded/store.js. */
const fileKey = (filename) => createHash('sha1').update(String(filename).trim().toLowerCase()).digest('hex').slice(0, 24);
const baseName = (name) => String(name || '').split(/[\\/]/).pop().trim().toLowerCase();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function report(key, body) {
  const res = await fetch(`${BASE}/embedded/${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, helper: HELPER_ID }),
    signal: AbortSignal.timeout(30_000),
  });
  return res.status;
}

function run(cmd, args, timeoutMs, { onStdout = null, job = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    const out = [];
    const err = [];
    const timer = setTimeout(() => child.kill(), timeoutMs);
    if (job) job.kill = () => child.kill();
    child.stdout.on('data', (d) => {
      out.push(d);
      if (onStdout) onStdout(Buffer.concat(out));
    });
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: Buffer.from(error.message) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    });
  });
}

/** Every file of every torrent the local streaming server has open. */
/** Every file of every torrent one streaming server has open. */
async function filesOn(server) {
  const stats = await getJson(`${server}/stats.json`, 8_000);
  const files = [];
  for (const torrent of Object.values(stats || {})) {
    if (!torrent?.infoHash || !Array.isArray(torrent.files)) continue;
    torrent.files.forEach((file, idx) => files.push({ server, infoHash: torrent.infoHash, idx, name: file.name || file.path || '', length: file.length, siblings: torrent.files }));
  }
  return files;
}

let lanServers = [];
let lanScannedAt = 0;

/** This computer's home-network addresses (only /24 networks: a home LAN). */
function homeNetworks() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && a.netmask === '255.255.255.0' && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address)) out.push(a.address);
    }
  }
  return out;
}

const portOpen = (host, port, ms) =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(ms, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

/** This device is on Wi-Fi (Android names the Wi-Fi interface wlan0). */
const onWifi = () =>
  Object.entries(os.networkInterfaces()).some(([name, list]) => /^wlan\d+$/.test(name) && (list || []).some((a) => a.family === 'IPv4' && !a.internal));

/** Reading the next episode ahead is allowed now. */
const mayReadAhead = () => PREFETCH !== 'off' && (PREFETCH !== 'wifi' || onWifi());

const localUrl = new URL(LOCAL);
/** Stremio's streaming server on this device answers (on a phone: the app is open). */
const localStremioUp = () => portOpen(localUrl.hostname, Number(localUrl.port) || 80, 1_500);

/** Finds the other Stremio streaming servers at home (TV boxes, phones). */
async function scanLan() {
  lanScannedAt = Date.now();
  if (!SCAN_HOME) return;
  const own = homeNetworks();
  const hosts = own.flatMap((ip) => {
    const prefix = ip.split('.').slice(0, 3).join('.');
    return Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`).filter((h) => !own.includes(h));
  });
  const open = [];
  for (let i = 0; i < hosts.length; i += 64) {
    const batch = hosts.slice(i, i + 64);
    const results = await Promise.all(batch.map((h) => portOpen(h, STREMIO_PORT, 400)));
    batch.forEach((h, k) => results[k] && open.push(h));
  }
  const found = [];
  for (const host of open) {
    const server = `http://${host}:${STREMIO_PORT}`;
    try {
      await getJson(`${server}/stats.json`, 3_000);
      found.push(server);
    } catch {
      // not a Stremio streaming server
    }
  }
  lanServers = found;
  log('home-players', { servers: found });
}

/** Files open on this computer and on every player found at home. */
async function allFiles() {
  const lists = await Promise.all([LOCAL, ...lanServers].map((server) => filesOn(server).catch(() => [])));
  return lists.flat();
}

/** The English text track inside a file: a full track before signs/songs-only ones. */
async function englishTrack(url, job = null) {
  const probe = await run(FFPROBE, ['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=index,codec_name:stream_tags=language,title', '-of', 'json', url], 90_000, { job });
  if (probe.code !== 0) throw new Error(`ffprobe: ${probe.stderr.toString().slice(0, 200)}`);
  const streams = JSON.parse(probe.stdout.toString('utf8') || '{}').streams || [];
  const english = streams.filter(
    (s) => TEXT_CODECS.has(s.codec_name) && (/^(en|eng)$/i.test(s.tags?.language || '') || /english/i.test(s.tags?.title || '')),
  );
  const full = english.filter((s) => !/sign|song|forced|commentary/i.test(s.tags?.title || ''));
  return full[0] || english[0] || null;
}

// Background reads: three times the pace of playback where ffmpeg has
// -readrate (5.0 and later, as in Termux), else the pace of playback (-re;
// Stremio's own ffmpeg on Windows is 4.x). Light either way: an episode's
// worth of chunks spread over a third of its length at most.
let pace = null;
async function paceArgs() {
  if (!pace) {
    const help = await run(FFMPEG, ['-hide_banner', '-h', 'long'], 30_000);
    pace = /-readrate\b/.test(help.stdout.toString()) ? ['-readrate', '3'] : ['-re'];
  }
  return pace;
}

/** Start time (ms) of the last line in SRT or ASS text, 0 when none. */
function lastStartMs(text, ass) {
  const re = ass ? /^Dialogue:\s*\d+,(\d+):(\d\d):(\d\d)[.,](\d+)/gm : /(\d\d):(\d\d):(\d\d)[,.](\d{1,3})\s*-->/g;
  let last = 0;
  for (const m of text.matchAll(re)) last = Math.max(last, ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000);
  return last;
}

/**
 * Reads the English track as SRT (ffmpeg, or the JavaScript MKV reader): the
 * opening READ_MINUTES of the file, or the whole file when `full` (the server
 * asks for that when no Hebrew file fits and the track itself is translated).
 */
async function readTrack(file, { full = false, paced = false, onStep = null, job = null } = {}) {
  const url = `${file.server}/${file.infoHash}/${file.idx}`;
  const untilMs = full ? 0 : READ_UNTIL_MS;
  const asSrt = (found) => (found.kind === 'ass' ? assDialogueToSrt(found.text) : found.text);
  if (READER === 'js') {
    // The same as with ffmpeg: steps of the opening, a paced background read
    // (three times the pace of playback), and a stop on demand.
    const stop = new AbortController();
    if (job) job.kill = () => stop.abort();
    const stepMs = onStep && untilMs ? STEP_MS.filter((ms) => ms < untilMs) : [];
    let found;
    try {
      found = await readEnglishSubtitles(url, {
        untilMs,
        signal: stop.signal,
        paceRate: paced ? 3 : 0,
        stepMs,
        onStep: stepMs.length ? (soFar) => onStep(asSrt(soFar)) : null,
        timeoutMs: paced ? 4 * 60 * 60 * 1000 : 10 * 60 * 1000,
      });
    } catch (error) {
      if (job?.stopped) return null;
      // A format this reader cannot read: no answer about its track (a helper
      // with ffmpeg can still read it).
      if (error instanceof UnsupportedFile) return { unsupported: true };
      throw error;
    }
    if (job?.stopped || !found) return null;
    return asSrt(found);
  }
  const track = await englishTrack(url, job);
  if (job?.stopped) return null;
  if (!track) return null;
  // ASS tracks are read as they are, so the dialogue can be told from signs,
  // songs and typesetting (fan releases carry thousands of such lines).
  const ass = track.codec_name === 'ass' || track.codec_name === 'ssa';
  const args = ass ? ['-c:s', 'copy', '-f', 'ass'] : ['-c:s', 'srt', '-f', 'srt'];
  // -t as an output option: ffmpeg stops reading the file once the track passes it.
  const limit = untilMs ? ['-t', String(untilMs / 1000)] : [];
  const pace = paced ? await paceArgs() : [];
  // Steps of the opening: what was read so far, cut at the last whole line.
  const steps = onStep && untilMs ? STEP_MS.filter((ms) => ms < untilMs) : [];
  const onStdout = steps.length
    ? (buf) => {
        const text = buf.toString('utf8').replace(/\r/g, '');
        const cut = ass ? text.lastIndexOf('\n') : text.lastIndexOf('\n\n');
        const done = cut > 0 ? text.slice(0, cut + 1) : '';
        const reached = lastStartMs(done, ass);
        while (steps.length && reached >= steps[0]) {
          steps.shift();
          onStep(ass ? assDialogueToSrt(done) : done);
        }
      }
    : null;
  const timeout = paced ? 4 * 60 * 60 * 1000 : 10 * 60 * 1000;
  const extract = await run(FFMPEG, ['-v', 'error', ...pace, '-i', url, '-map', `0:${track.index}`, ...args, ...limit, '-flush_packets', '1', 'pipe:1'], timeout, { onStdout, job });
  if (job?.stopped) return null;
  if (extract.code !== 0 || !extract.stdout.length) throw new Error(`ffmpeg: ${extract.stderr.toString().slice(0, 200)}`);
  const text = extract.stdout.toString('utf8');
  return ass ? assDialogueToSrt(text) : text;
}

/** "... - 0385 - ..." -> the file named "... - 0386 - ..." in the same torrent; "S05E03" -> "S05E04". */
export function nextEpisodeFile(file) {
  const name = file.name;
  const numbers = [...name.matchAll(/\d+/g)].reverse();
  for (const m of numbers) {
    const next = String(Number(m[0]) + 1).padStart(m[0].length, '0');
    const prefix = name.slice(0, m.index) + next;
    const found = file.siblings.findIndex((s) => {
      const other = s.name || s.path || '';
      return other.startsWith(prefix) && !/\d/.test(other.charAt(prefix.length));
    });
    if (found >= 0) {
      const sibling = file.siblings[found];
      return { server: file.server, infoHash: file.infoHash, idx: found, name: sibling.name || sibling.path, length: sibling.length, siblings: file.siblings };
    }
  }
  return null;
}

const handled = new Map(); // key -> time

async function deliver(file, key, filename, { full = false, paced = false, job = null } = {}) {
  const started = Date.now();
  const partial = !full && READ_UNTIL_MS > 0;
  // One id per read; the uploads of a read go out one after another, so a
  // step never arrives after the read's last upload (and the server drops a
  // late step of a finished read).
  const read = randomUUID().slice(0, 12);
  let sent = Promise.resolve();
  let seq = 0;
  // Steps go out only for a read the player waits for.
  const onStep = paced
    ? null
    : (srt) => {
        if (!srt.includes('-->')) return;
        const n = ++seq;
        sent = sent.then(() => report(key, { status: 'ready', srt, filename, size: file.length, partial: true, final: false, read, seq: n }).catch(() => {}));
        log('step', { file: filename, lines: (srt.match(/-->/g) || []).length, seconds: Math.round((Date.now() - started) / 1000) });
      };
  try {
    // Tell the server a read is under way, so the player's request keeps waiting.
    if (!paced) await report(key, { status: 'reading', filename, size: file.length }).catch(() => {});
    const srt = await readTrack(file, { full, paced, onStep, job });
    await sent;
    // Stopped on purpose: the player opened this file (it is read again at
    // full speed), or another one (the server stops waiting for this one).
    if (job?.stopped) {
      if (job.tellServer) await report(key, { status: 'failed', filename, reason: 'another file was opened on this device' }).catch(() => {});
      return false;
    }
    if (srt?.unsupported) {
      await report(key, { status: 'not-found', filename, reason: 'this helper cannot read the format (no ffmpeg)' });
      log('unsupported-format', { file: filename });
      return false;
    }
    if (srt === null) {
      // noTrack: this helper has the file and looked inside - a final answer.
      await report(key, { status: 'not-found', filename, reason: 'no English text track in the file', noTrack: true });
      log('no-english-track', { file: filename });
      return false;
    }
    // A track was there but nothing came out of it: not a final answer.
    if (!srt || !srt.includes('-->')) throw new Error('the English track came out empty');
    const status = await report(key, { status: 'ready', srt, filename, size: file.length, partial, read, seq: ++seq });
    log('uploaded', { file: filename, bytes: Buffer.byteLength(srt), seconds: Math.round((Date.now() - started) / 1000), partial, status });
    return true;
  } catch (error) {
    await sent;
    if (job?.stopped) {
      if (job.tellServer) await report(key, { status: 'failed', filename, reason: 'another file was opened on this device' }).catch(() => {});
      return false;
    }
    await report(key, { status: 'failed', filename, reason: error.message.slice(0, 200) }).catch(() => {});
    log('read-failed', { file: filename, error: error.message.slice(0, 200) });
    return false;
  }
}

// Two lanes, one file at a time in each. Files the player waits for are read
// at once, the opening only. Reads nobody waits for (the next episode, a whole
// track for next time) go in the background lane at the pace of playback, so
// they never hold up a file the player opens.
function lane() {
  const jobs = [];
  const state = { busy: false };
  const work = async () => {
    state.busy = true;
    while (jobs.length) await jobs.shift()().catch((error) => log('job-failed', { error: error.message }));
    state.busy = false;
  };
  state.add = (job) =>
    new Promise((resolve, reject) => {
      jobs.push(() => Promise.resolve().then(job).then(resolve, reject));
      if (!state.busy) work();
    });
  return state;
}
const now = lane();
const later = lane();
// The opening read of the file each player has open (by its Stremio server:
// this device's, or a player at home): a file opened later on the same player
// stops it (the viewer moved on; 05.12.2026 a finished episode's read held the
// next one up for 30 s). Later = listed later by the server, whichever search
// finishes first.
const current = new Map(); // player server -> { key, order, job }
let listed = 0;
// Background reads of the next episode, by key: stopped when the player opens that file.
const ahead = new Map(); // key -> { stopped, kill }

/**
 * Finds the file in the Stremio server(s) this helper reads from, then queues
 * the read. The search runs on its own, never in a lane: every helper is asked
 * about every file a player opens anywhere at home, and the 15 s spent looking
 * for one that plays on another device must not hold up the one playing here
 * (05.12.2026: a TV box waited 30 s that way).
 */
async function handle(item) {
  // By name when the player sent one, else by exact size in bytes.
  const matches = (f) => (item.filename ? baseName(f.name) === baseName(item.filename) : item.size && String(f.length) === String(item.size));
  const find = async () => (await allFiles()).find(matches);
  // The player may ask before Stremio's server has opened the torrent: the
  // server is told at once that this helper is looking (before the first
  // look, which can itself take seconds), so it keeps waiting for the answer.
  const until = Date.now() + FIND_WAIT_MS;
  await report(item.key, { status: 'looking', filename: item.filename }).catch(() => {});
  let file = await find();
  while (!file && Date.now() < until) {
    await sleep(FIND_RETRY_MS);
    file = await find();
  }
  // A player that started after the last scan: look again (at most once a minute).
  if (!file && Date.now() - lanScannedAt > LAN_RESCAN_MS) {
    await scanLan();
    file = await find();
  }
  if (!file) {
    await report(item.key, { status: 'not-found', reason: 'not playing at home' });
    log('not-here', { file: item.filename, size: item.size });
    return;
  }
  const fileName = file.name.split(/[\\/]/).pop();
  // The whole track is asked for only when nothing fits the opening: read for
  // next time, at the pace of playback.
  const full = Boolean(item.full);
  if (full) {
    await later.add(async () => {
      log('reading', { file: fileName, from: file.server, full });
      await deliver(file, item.key, item.filename || fileName, { full, paced: true });
      readAhead(file, { full, key: item.key });
    });
    return;
  }
  const player = file.server;
  const order = item.order || 0;
  const open = current.get(player);
  // This player has since opened a newer file: this one is no longer watched.
  if (open && open.key !== item.key && open.order > order) {
    await report(item.key, { status: 'failed', filename: item.filename, reason: 'another file was opened on this device' }).catch(() => {});
    log('read-skipped', { file: fileName, reason: 'a newer file is open' });
    return;
  }
  // A newer file opened on this player: the read of the one before stops.
  if (open && open.key !== item.key) {
    open.job.stopped = true;
    open.job.tellServer = true;
    open.job.kill?.();
    log('read-stopped', { reason: 'another file opened' });
  }
  const job = { stopped: false, kill: null };
  current.set(player, { key: item.key, order, job });
  try {
    await now.add(async () => {
      if (job.stopped) {
        // Stopped before its turn came: the server stops waiting for it too.
        if (job.tellServer) await report(item.key, { status: 'failed', filename: item.filename, reason: 'another file was opened on this device' }).catch(() => {});
        return;
      }
      log('reading', { file: fileName, from: file.server, full });
      await deliver(file, item.key, item.filename || fileName, { job });
      if (!job.stopped) readAhead(file, { full, key: item.key });
    });
  } finally {
    if (current.get(player)?.job === job) current.delete(player);
  }
}

/**
 * The next episode of the same torrent, read in the background so it opens in
 * sync at once: its opening, or its whole track when this episode needed its
 * whole track (nothing on the sites fits the series, so it is translated).
 */
function readAhead(file, { full = false, key = null } = {}) {
  const next = nextEpisodeFile(file);
  if (!next) return;
  const nextName = next.name.split(/[\\/]/).pop();
  const nextKey = fileKey(nextName);
  // The server translates the next episode ahead when it has no Hebrew: with
  // its real file name it picks the same subtitle the player will ask for.
  if (key && !full) report(key, { status: 'next', filename: nextName }).catch(() => {});
  const id = full ? `${nextKey}:full` : nextKey;
  if (handled.has(id)) return;
  if (!mayReadAhead()) {
    log('no-read-ahead', { file: nextName, reason: 'not on Wi-Fi' });
    return;
  }
  handled.set(id, Date.now());
  const job = { id, stopped: false, kill: null };
  ahead.set(nextKey, job);
  const readNext = async () => {
    if (job.stopped) return;
    // Still on Wi-Fi when its turn comes; otherwise leave it to the player's own request.
    if (!mayReadAhead()) {
      handled.delete(id);
      log('no-read-ahead', { file: nextName, reason: 'not on Wi-Fi' });
      return;
    }
    log('reading-next', { file: nextName, full });
    await deliver(next, nextKey, nextName, { full, paced: true, job });
    ahead.delete(nextKey);
  };
  setTimeout(() => later.add(readNext).catch((error) => log('job-failed', { error: error.message })), PREFETCH_DELAY_MS).unref?.();
}

// Polling never waits for a read, so the server always knows the helper is running.
async function poll() {
  let pending;
  try {
    pending = (await getJson(`${BASE}/embedded/pending?helper=${encodeURIComponent(HELPER_ID)}`, 10_000)).pending || [];
  } catch (error) {
    log('server-unreachable', { error: error.message });
    return;
  }
  const time = Date.now();
  for (const [key, at] of handled) if (time - at > REMEMBER_MS) handled.delete(key);
  for (const item of pending) {
    // The player opened an episode still being read ahead slowly: stop that
    // read, this one goes at full speed.
    const slow = !item.full && ahead.get(item.key);
    if (slow) {
      slow.stopped = true;
      slow.kill?.();
      ahead.delete(item.key);
      // Its own mark (a whole-track read ahead is marked "<key>:full"), so a
      // later request for the whole track is not taken for this stopped read.
      handled.delete(slow.id);
      handled.delete(item.key);
      log('ahead-stopped', { file: item.filename });
    }
    // A request for the whole track comes after the opening was read: a new job.
    const id = item.full ? `${item.key}:full` : item.key;
    if (handled.has(id)) continue;
    handled.set(id, Date.now());
    // The order the server listed it in: a file opened later on the same
    // player wins over one opened before, whichever search ends first.
    item.order = ++listed;
    // Once answered the server stops listing the file for this helper; if it
    // lists it again it is a new request (05.12.2026: a repeated request for a
    // whole track was ignored for half an hour), so the mark goes with the job.
    handle(item)
      .catch((error) => log('job-failed', { error: error.message }))
      .finally(() => handled.delete(id));
  }
}

log('started', { helper: HELPER_ID, server: SERVER, stremio: LOCAL, reader: READER === 'js' ? 'javascript' : FFMPEG, scanHome: SCAN_HOME, pollOnlyWhileStremio: POLL_ONLY_WHILE_STREMIO, readAhead: PREFETCH, readMinutes: READ_MINUTES || 'all' });
await scanLan().catch((error) => log('scan-failed', { error: error.message }));
let idle = false;
for (;;) {
  // While a file is being read Stremio is open anyway; keep polling so the
  // server knows the read is still under way.
  if (POLL_ONLY_WHILE_STREMIO && !now.busy && !later.busy && !(await localStremioUp())) {
    if (!idle) log('idle', { reason: 'Stremio is not open' });
    idle = true;
    await sleep(IDLE_CHECK_MS);
    continue;
  }
  if (idle) log('awake');
  idle = false;
  await poll();
  await sleep(POLL_MS);
}
