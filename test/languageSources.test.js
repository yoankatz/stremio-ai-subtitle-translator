// The Hebrew sites: a slow site does not hold up the list, and its late
// answer is kept for the next ask instead of being lost.

import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { listLanguageSource } from '../src/sources/languageSources.js';

const hostOf = (base) => new URL(base).hostname;

/** Fake sites: each answers one file after its own delay; requests are counted per host. */
function fakeSites(delayByHost) {
  const asked = {};
  const original = globalThis.fetch;
  globalThis.fetch = (url, init = {}) => {
    const host = new URL(String(url)).hostname;
    asked[host] = (asked[host] || 0) + 1;
    const body = JSON.stringify({ subtitles: [{ id: `[X]${host}.Release`, url: `https://${host}/file.srt`, lang: 'heb' }] });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response(body, { status: 200 })), delayByHost[host] ?? 0);
      init.signal?.addEventListener('abort', () => (clearTimeout(timer), reject(init.signal.reason)));
    });
  };
  return { asked, restore: () => (globalThis.fetch = original) };
}

test('Hebrew sites: a slow site does not hold up the list, and its late answer is kept', async () => {
  const fast = hostOf(config.wizdomBase);
  const slow = hostOf(config.ktuvitBase);
  const sites = fakeSites({ [fast]: 10, [slow]: 2_600 });
  try {
    const query = { type: 'movie', videoId: 'tt9999901' };
    const t0 = Date.now();
    const first = await listLanguageSource(query);
    assert.ok(Date.now() - t0 < 2_500, 'answered within the wait');
    assert.deepEqual(first.map((f) => new URL(f.url).hostname), [fast]);

    await new Promise((resolve) => setTimeout(resolve, 900)); // the slow site answers meanwhile
    const second = await listLanguageSource(query);
    assert.deepEqual(second.map((f) => new URL(f.url).hostname).sort(), [fast, slow].sort());
    assert.equal(sites.asked[slow], 1, 'the late answer was kept, not asked for again');
  } finally {
    sites.restore();
  }
});
