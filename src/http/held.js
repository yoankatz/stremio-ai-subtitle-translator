// A subtitle download that has to wait for work (a translation, the timing
// check). TV players download a subtitle once and keep whatever came back, so
// the request is held open instead of answered with a placeholder. Two things
// keep the player from giving up while it waits:
//   1. headers leave immediately (Stremio's own server allows 10 s for them);
//   2. a blank line is sent every couple of seconds, so no read timeout
//      fires. Blank lines before the first cue are valid in SRT.

import { config } from '../config.js';
import { CORS, SRT_TYPE } from './respond.js';

const HELD_HEADERS = {
  ...CORS,
  'Content-Type': SRT_TYPE,
  'Cache-Control': 'no-store',
  'X-Accel-Buffering': 'no', // ask reverse proxies not to buffer the trickle
};

/**
 * Sends the headers and starts the trickle.
 * @returns {() => void} stops the trickle (call before res.end)
 */
export function holdOpen(res) {
  res.writeHead(200, HELD_HEADERS);
  res.write('\n'); // first byte now, so every proxy on the way flushes the headers
  const keepAlive = setInterval(() => res.write('\n'), config.keepAliveMs);
  res.on('close', () => clearInterval(keepAlive));
  return () => clearInterval(keepAlive);
}

/** Resolves to {done, value}: whether the promise settled within ms. */
export const within = (promise, ms) =>
  Promise.race([promise.then((value) => ({ done: true, value })), new Promise((resolve) => setTimeout(() => resolve({ done: false }), ms).unref())]);
