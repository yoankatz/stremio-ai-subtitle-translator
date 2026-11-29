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
//   HELPER_READER  "js" on devices without ffmpeg (Android TV, phones)
//   HELPER_LAN     "off" to read only what this device plays (default: also
//                  the other Stremio players on the home network)
//   HELPER_ID      a name for this device (default: its host name)
// See README, "Sync to the played file".

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assDialogueToSrt } from './ass-dialogue.mjs';
import { readEnglishSubtitles } from './mkv-subs.mjs';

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
// "js" on devices without ffmpeg (TV boxes, phones): MKV files are read by mkv-subs.mjs.
const READER = (process.env.HELPER_READER || 'ffmpeg').toLowerCase();
// "off" where this device should only read what it plays itself (a TV box).
const SCAN_HOME = (process.env.HELPER_LAN || 'on').toLowerCase() !== 'off';

const POLL_MS = 2_000;
const PREFETCH_DELAY_MS = 30_000;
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

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    const out = [];
    const err = [];
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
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
async function englishTrack(url) {
  const probe = await run(FFPROBE, ['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=index,codec_name:stream_tags=language,title', '-of', 'json', url], 90_000);
  if (probe.code !== 0) throw new Error(`ffprobe: ${probe.stderr.toString().slice(0, 200)}`);
  const streams = JSON.parse(probe.stdout.toString('utf8') || '{}').streams || [];
  const english = streams.filter(
    (s) => TEXT_CODECS.has(s.codec_name) && (/^(en|eng)$/i.test(s.tags?.language || '') || /english/i.test(s.tags?.title || '')),
  );
  const full = english.filter((s) => !/sign|song|forced|commentary/i.test(s.tags?.title || ''));
  return full[0] || english[0] || null;
}

/** Reads the whole English track as SRT (ffmpeg, or the JavaScript MKV reader, goes through the file once). */
async function readTrack(file) {
  const url = `${file.server}/${file.infoHash}/${file.idx}`;
  if (READER === 'js') {
    const found = await readEnglishSubtitles(url);
    if (!found) return null;
    return found.kind === 'ass' ? assDialogueToSrt(found.text) : found.text;
  }
  const track = await englishTrack(url);
  if (!track) return null;
  // ASS tracks are read as they are, so the dialogue can be told from signs,
  // songs and typesetting (fan releases carry thousands of such lines).
  const ass = track.codec_name === 'ass' || track.codec_name === 'ssa';
  const args = ass ? ['-c:s', 'copy', '-f', 'ass'] : ['-c:s', 'srt', '-f', 'srt'];
  const extract = await run(FFMPEG, ['-v', 'error', '-i', url, '-map', `0:${track.index}`, ...args, 'pipe:1'], 10 * 60 * 1000);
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

async function deliver(file, key, filename) {
  const started = Date.now();
  try {
    // Tell the server a read is under way, so the player's request keeps waiting.
    await report(key, { status: 'reading', filename, size: file.length }).catch(() => {});
    const srt = await readTrack(file);
    if (!srt) {
      await report(key, { status: 'not-found', filename, reason: 'no English text track in the file' });
      log('no-english-track', { file: filename });
      return false;
    }
    const status = await report(key, { status: 'ready', srt, filename, size: file.length });
    log('uploaded', { file: filename, bytes: Buffer.byteLength(srt), seconds: Math.round((Date.now() - started) / 1000), status });
    return true;
  } catch (error) {
    await report(key, { status: 'failed', filename, reason: error.message.slice(0, 200) }).catch(() => {});
    log('read-failed', { file: filename, error: error.message.slice(0, 200) });
    return false;
  }
}

// One file is read at a time (each read pulls the whole file through the
// torrent); files the player asked for go before episodes read ahead.
const queue = []; // { run: () => Promise, ahead: boolean }
let working = false;

function enqueue(job) {
  if (job.ahead) queue.push(job);
  else {
    const firstAhead = queue.findIndex((j) => j.ahead);
    queue.splice(firstAhead === -1 ? queue.length : firstAhead, 0, job);
  }
  if (!working) work();
}

async function work() {
  working = true;
  while (queue.length) {
    const job = queue.shift();
    await job.run().catch((error) => log('job-failed', { error: error.message }));
  }
  working = false;
}

async function handle(item) {
  // By name when the player sent one, else by exact size in bytes.
  const matches = (f) => (item.filename ? baseName(f.name) === baseName(item.filename) : item.size && String(f.length) === String(item.size));
  const find = async () => (await allFiles()).find(matches);
  let file = await find();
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
  log('reading', { file: fileName, from: file.server });
  await deliver(file, item.key, item.filename || fileName);

  // The next episode of the same torrent, read ahead so it opens in sync at once.
  const next = nextEpisodeFile(file);
  if (!next) return;
  const nextName = next.name.split(/[\\/]/).pop();
  const nextKey = fileKey(nextName);
  if (handled.has(nextKey)) return;
  handled.set(nextKey, Date.now());
  setTimeout(() => enqueue({ ahead: true, run: () => (log('reading-next', { file: nextName }), deliver(next, nextKey, nextName)) }), PREFETCH_DELAY_MS);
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
  const now = Date.now();
  for (const [key, at] of handled) if (now - at > REMEMBER_MS) handled.delete(key);
  for (const item of pending) {
    if (handled.has(item.key)) continue;
    handled.set(item.key, Date.now());
    enqueue({ ahead: false, run: () => handle(item) });
  }
}

log('started', { helper: HELPER_ID, server: SERVER, stremio: LOCAL, reader: READER === 'js' ? 'javascript' : FFMPEG, scanHome: SCAN_HOME });
await scanLan().catch((error) => log('scan-failed', { error: error.message }));
for (;;) {
  await poll();
  await sleep(POLL_MS);
}
