// Sources that carry one language only. For Hebrew there are two: Wizdom and
// Ktuvit. A source for another language would be added here.
//
// Each is a second opinion: when one is down the addon behaves as if it had
// nothing from it, and the others still count.

import { config } from '../config.js';
import { target } from '../language/target.js';
import { logEvent } from '../util/log.js';
import { listWizdom } from './wizdom.js';
import { listKtuvit } from './ktuvit.js';

const BY_LANGUAGE = {
  heb: [
    { origin: 'wizdom', list: listWizdom, base: () => config.wizdomBase },
    { origin: 'ktuvit', list: listKtuvit, base: () => config.ktuvitBase },
  ],
};

const sourcesFor = (code) => BY_LANGUAGE[code] || [];

/** Same release, written slightly differently on each site. */
const releaseKey = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** First of each site, then the second of each... so every site's best file is near the top. */
function interleave(lists) {
  const out = [];
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) {
    for (const list of lists) if (list[i]) out.push(list[i]);
  }
  return out;
}

/** The same release mirrored on two sites is offered once. */
function withoutRepeats(files) {
  const seen = new Set();
  return files.filter((file) => {
    const key = releaseKey(file.name);
    if (!key) return true;
    return !seen.has(key) && seen.add(key);
  });
}

/** One list from several sites' lists, each in its own order. */
export const mergeSourceLists = (lists) => withoutRepeats(interleave(lists));

// The same video is asked about several times within a minute (the list, the
// timing check, the translation hints). A complete answer is kept for ten
// minutes. An answer with a site missing is kept for one: the site is tried
// again soon, but the asks right behind it do not each wait for it to time
// out (Ktuvit timed out on three episodes in a row once, 18.12.2026).
const TTL_MS = 10 * 60 * 1000;
const PARTIAL_TTL_MS = 60 * 1000;
const MAX_ENTRIES = 200;
const cache = new Map(); // key -> { at, ttl, files }

async function askAll(query) {
  let complete = true;
  const lists = await Promise.all(
    sourcesFor(target.code).map(async ({ origin, list }) => {
      try {
        return await list(query);
      } catch (error) {
        complete = false;
        logEvent(`${origin}-failed`, { videoId: query.videoId, error: error.message });
        return [];
      }
    }),
  );
  return { files: mergeSourceLists(lists), complete };
}

/**
 * Never throws.
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 * @returns {Promise<Array<{url:string, lang:string, name:string, origin:string}>>}
 */
export async function listLanguageSource(query) {
  const key = `${target.code}|${query.type}|${query.videoId}|${query.extra || ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.files;

  const { files, complete } = await askAll(query);
  cache.delete(key); // re-inserted last, so the oldest entry is the one let go
  cache.set(key, { at: Date.now(), ttl: complete ? TTL_MS : PARTIAL_TTL_MS, files });
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return files;
}

/** Host names this server may fetch target-language files from (exact names, from the settings). */
export function languageSourceHosts() {
  return sourcesFor(target.code)
    .map(({ base }) => base())
    .filter(Boolean)
    .map((base) => {
      try {
        return new URL(base).hostname;
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}
