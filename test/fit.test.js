import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN_FIT, applyFit, computeFit, fitFiles, isIdentity, mapTime, startsOf } from '../src/sync/fit.js';
import { parseSubtitles } from '../src/srt/parse.js';
import { srtTimeToMs } from '../src/srt/timeMs.js';

// Deterministic pseudo-random numbers, so the test never flakes.
function random(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** A reference "film": ~1500 lines with irregular gaps, like real dialogue. */
function referenceTimes(seed = 7, count = 1500) {
  const r = random(seed);
  const times = [];
  let t = 60_000;
  for (let i = 0; i < count; i++) {
    t += 800 + Math.floor(r() * 4200);
    times.push(t);
  }
  return times;
}

const pad = (n, w) => String(n).padStart(w, '0');
const srtTime = (ms) =>
  `${pad(Math.floor(ms / 3_600_000), 2)}:${pad(Math.floor((ms % 3_600_000) / 60_000), 2)}:${pad(Math.floor((ms % 60_000) / 1000), 2)},${pad(ms % 1000, 3)}`;
const toSrt = (times, text = (i) => `שורה ${i}`) =>
  times.map((t, i) => `${i + 1}\n${srtTime(Math.round(t))} --> ${srtTime(Math.round(t) + 1500)}\n${text(i)}\n`).join('\n');

test('a file of another release is fitted: frame rate, shift and a cut in the middle', () => {
  const ref = referenceTimes();
  const scale = 25 / 23.976;
  // The other release runs at 25 fps (shorter times), starts 7.3 s later, and
  // from line 700 on is 3 s later still (a longer scene there).
  const other = ref.map((t, i) => t / scale + 7300 + (i >= 700 ? 3000 : 0));
  const fit = computeFit(ref, other);
  assert.ok(Math.abs(fit.scale - scale) < 1e-6, `scale ${fit.scale}`);
  assert.ok(fit.peak > 0.9, `peak ${fit.peak}`);
  assert.ok(fit.blocks.length >= 1, 'the cut is found');
  const worst = Math.max(...other.map((t, i) => Math.abs(mapTime(fit, t) - ref[i])));
  assert.ok(worst <= 250, `every line within 250 ms, worst ${worst}`);
});

test('a file that already fits needs nothing', () => {
  const ref = referenceTimes(3);
  const fit = computeFit(ref, ref.slice());
  assert.ok(isIdentity(fit));
  assert.ok(fit.peak > 0.99);
});

test('unrelated timing stays under the acceptance line', () => {
  const fit = computeFit(referenceTimes(11), referenceTimes(99));
  assert.ok(fit.peak < MIN_FIT, `peak ${fit.peak}`);
});

test('applyFit rewrites only the times and keeps the text byte for byte', () => {
  const ref = referenceTimes(5, 300);
  const shifted = ref.map((t) => t + 4200);
  const odd = (i) => (i % 2 ? '"המסע הגדול" מציג' : '<i>.שלום</i>');
  const raw = toSrt(shifted, odd).replace(/\n/g, '\r\n');
  const fit = fitFiles(toSrt(ref), raw);
  assert.equal(fit.offsetMs, 4200);
  const out = applyFit(raw, fit);
  assert.equal(out.replace(/\d\d:\d\d:\d\d,\d\d\d/g, 'T'), raw.replace(/\d\d:\d\d:\d\d,\d\d\d/g, 'T'), 'only times changed');
  const cues = parseSubtitles(out);
  assert.equal(cues.length, 300);
  cues.forEach((cue, i) => assert.ok(Math.abs(srtTimeToMs(cue.start) - Math.round(ref[i])) <= 1));
  assert.deepEqual(startsOf(cues).length, 300);
});

test('a reference of only the opening minutes still finds the shift, and a PAL frame rate', () => {
  const ref = referenceTimes(21, 500); // ~25 minutes of dialogue
  const opening = ref.filter((t) => t < 6 * 60_000);
  // Another release, 4.2 s later: the shift from the opening holds to the end.
  const shifted = ref.map((t) => t + 4200);
  const shiftFit = computeFit(opening, shifted);
  assert.equal(shiftFit.scale, 1);
  const worst = Math.max(...shifted.map((t, i) => Math.abs(mapTime(shiftFit, t) - ref[i])));
  assert.ok(worst <= 250, `shift: every line within 250 ms, worst ${worst}`);
  // A 25 fps release: 4% shorter times, plain to see within six minutes.
  const pal = ref.map((t) => t / (25 / 23.976) + 1500);
  const palFit = computeFit(opening, pal);
  assert.ok(Math.abs(palFit.scale - 25 / 23.976) < 1e-6, `scale ${palFit.scale}`);
  const worstPal = Math.max(...pal.map((t, i) => Math.abs(mapTime(palFit, t) - ref[i])));
  assert.ok(worstPal <= 300, `PAL: every line within 300 ms, worst ${worstPal}`);
});

test('a reference of only the opening minutes never guesses 24 against 23.976 fps', () => {
  const ref = referenceTimes(5, 500);
  const opening = ref.filter((t) => t < 6 * 60_000);
  // 0.1% apart: 0.4 s over six minutes, too little to measure from the opening.
  const ntsc = ref.map((t) => t * (24 / 23.976));
  const fit = computeFit(opening, ntsc);
  assert.ok(![24 / 23.976, 23.976 / 24].includes(fit.scale), `scale ${fit.scale}`);
  // The whole reference still measures it.
  const whole = computeFit(ref, ntsc);
  assert.ok(Math.abs(whole.scale - 23.976 / 24) < 1e-6, `whole scale ${whole.scale}`);
});
