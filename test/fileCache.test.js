// The download queue: a file a player waits for must not sit behind a timing
// check's downloads, and one busy site must not hold up another.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchText } from '../src/sources/fileCache.js';

const SRT = '1\n00:00:01,000 --> 00:00:02,000\nx\n';

/** Replaces fetch: every request waits until released by the test; the order they reached the network is kept. */
function heldNetwork() {
  const started = [];
  const waiting = new Map();
  const original = globalThis.fetch;
  globalThis.fetch = (url) =>
    new Promise((resolve) => {
      started.push(String(url));
      waiting.set(String(url), () => resolve(new Response(SRT, { status: 200 })));
    });
  const release = (url) => waiting.get(url)?.();
  const releaseAll = () => [...waiting.values()].forEach((go) => go());
  return { started, release, releaseAll, restore: () => (globalThis.fetch = original) };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('download queue: a file the player waits for goes ahead of a check queued before it', async () => {
  const net = heldNetwork();
  try {
    const check = Array.from({ length: 6 }, (_, i) => `https://queue-a.example/check-${i}.srt`);
    const checkJobs = check.map((url) => fetchText(url));
    const queuedTwice = check[5]; // queued by the check, then asked for by a player
    const playerJob = fetchText(queuedTwice, { urgent: true });
    await tick();
    assert.equal(net.started.length, 3, 'three at a time per site');

    net.release(check[0]);
    await tick();
    assert.equal(net.started[3], queuedTwice, 'the waited-for file is next, not check-3');

    net.releaseAll();
    await tick();
    net.releaseAll();
    assert.equal(await playerJob, SRT);
    await Promise.all(checkJobs);
    assert.equal(net.started.filter((u) => u === queuedTwice).length, 1, 'downloaded once');
  } finally {
    net.restore();
  }
});

test('download queue: a busy site does not hold up another', async () => {
  const net = heldNetwork();
  try {
    const busy = Array.from({ length: 5 }, (_, i) => fetchText(`https://queue-b.example/${i}.srt`));
    const other = fetchText('https://queue-c.example/hebrew.srt');
    await tick();
    assert.ok(net.started.includes('https://queue-c.example/hebrew.srt'));
    net.releaseAll();
    await tick();
    net.releaseAll();
    await Promise.all([...busy, other]);
  } finally {
    net.restore();
  }
});

test('download queue: a file queued twice is downloaded once even when both turns come while it downloads', async () => {
  const net = heldNetwork();
  try {
    const busy = Array.from({ length: 3 }, (_, i) => `https://queue-d.example/busy-${i}.srt`);
    const busyJobs = busy.map((url) => fetchText(url));
    const twice = 'https://queue-d.example/twice.srt';
    const checkJob = fetchText(twice); // queued by the check
    const playerJob = fetchText(twice, { urgent: true }); // then asked for by a player: queued again, in front
    await tick();

    net.release(busy[0]); // the player's turn: the download starts
    await tick();
    net.release(busy[1]); // the check's turn, while that download is still running
    await tick();
    assert.equal(net.started.filter((u) => u === twice).length, 1, 'the second turn joins the running download');

    net.releaseAll();
    await tick();
    net.releaseAll();
    assert.equal(await playerJob, SRT);
    assert.equal(await checkJob, SRT);
    await Promise.all(busyJobs);
  } finally {
    net.restore();
  }
});
