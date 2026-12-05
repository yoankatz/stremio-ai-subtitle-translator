// Downloads subtitle files for timing checks, with a short-lived cache: one
// opening of a video asks for the list several times, and the fitted file
// that the player then downloads needs the same two files again.

import { fetchWithTimeout } from '../util/fetchWithTimeout.js';

const MAX_BYTES = 2 * 1024 * 1024;
const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 80;
const cache = new Map(); // url -> { at, promise }

/** UTF-8 when the bytes are valid UTF-8, else the old Hebrew Windows code page. */
export function decodeSubtitle(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1255').decode(bytes);
  }
  return text.replace(/^﻿/, '');
}

async function download(url, timeoutMs) {
  const res = await fetchWithTimeout(url, { timeoutMs });
  if (!res.ok) throw new Error(`subtitle download HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error('subtitle file too large');
  return decodeSubtitle(bytes);
}

/** @returns {Promise<string>} the file's text */
export function fetchSubtitleText(url, { timeoutMs = 5_000 } = {}) {
  const now = Date.now();
  const hit = cache.get(url);
  if (hit && now - hit.at < TTL_MS) return hit.promise;

  const promise = download(url, timeoutMs);
  cache.set(url, { at: now, promise });
  promise.catch(() => cache.delete(url)); // a failure may succeed next time
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return promise;
}
