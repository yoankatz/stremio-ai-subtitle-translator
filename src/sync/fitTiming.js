// Finds the speed and shift that put one subtitle file on another's timing.
//
// Why a free speed search and not a list of frame rates: the case that
// prompted this (Classroom of the Elite S1E1, 17.12.2026) had its only English
// file running at 0.929 of the video's speed and 55 s early - not 25/23.976 or
// any other standard ratio. Measured on that episode: the right speed and
// shift score 0.43-0.98 against seven correctly timed files in seven
// languages; the same file against one other episode's files never passed 0.17.

import { voteShift } from './vote.js';

const SPEED_MIN = 0.9;
const SPEED_MAX = 1.1;
const COARSE_STEP = 0.002;
const FINE_STEP = 0.0001;
const REFINE_TOP = 3; // coarse winners refined
// A speed slightly off drifts further the longer the file: the steps shrink
// for long files so that, between two steps, the drift over the whole file
// stays within what the vote still sees as one shift (an episode at the
// coarse step drifts ~1.5 s; a film at the same step would drift 6 s and the
// European 23.976/25 speed was missed in a test).
const COARSE_DRIFT_MS = 1_500;
const FINE_DRIFT_MS = 150;

// Files that already agree are the common case; they skip the search.
const PLAIN_IS_ENOUGH = 0.6;
// A feature film has 1,500+ lines. The search only needs enough of them to
// see a pattern; samples keep a film as quick as an episode.
const COARSE_SAMPLE = 250;
const FINE_SAMPLE = 600;

// A speed other than 1 must earn its place: when the plain shift scores
// nearly as well, the plain shift is the truth and the "better" speed noise.
const IDENTITY_MARGIN = 0.05;

export const IDENTITY = Object.freeze({ scale: 1, shiftMs: 0 });

const range = (from, to, step) => {
  const out = [];
  for (let v = from; v <= to + step / 2; v += step) out.push(Number(v.toFixed(6)));
  return out;
};

/** Every k-th start, so that at most `size` remain. */
const sample = (starts, size) => {
  const step = Math.ceil(starts.length / size);
  return step <= 1 ? starts : starts.filter((_, i) => i % step === 0);
};

/**
 * @param {number[]} base start times (ms, sorted) of the file to move
 * @param {number[]} reference start times (ms, sorted) of a correctly timed file
 * @returns {{scale:number, shiftMs:number, peak:number, identityPeak:number}}
 *   base time t belongs at t*scale + shiftMs on the reference's timing.
 */
export function fitTiming(base, reference) {
  const plain = voteShift(base, reference, 1);
  if (plain.peak >= PLAIN_IS_ENOUGH) return { scale: 1, shiftMs: plain.shiftMs, peak: plain.peak, identityPeak: plain.peak };

  const spanMs = Math.max(1, base.at(-1) - base[0]);
  const coarseStep = Math.min(COARSE_STEP, (2 * COARSE_DRIFT_MS) / spanMs);
  const fineStep = Math.min(FINE_STEP, (2 * FINE_DRIFT_MS) / spanMs);

  const coarseBase = sample(base, COARSE_SAMPLE);
  const coarse = range(SPEED_MIN, SPEED_MAX, coarseStep)
    .map((scale) => ({ scale, ...voteShift(coarseBase, reference, scale) }))
    .sort((a, b) => b.peak - a.peak);

  const fineBase = sample(base, FINE_SAMPLE);
  let best = { scale: 1, ...voteShift(fineBase, reference, 1) };
  for (const candidate of coarse.slice(0, REFINE_TOP)) {
    for (const scale of range(candidate.scale - coarseStep, candidate.scale + coarseStep, fineStep)) {
      const vote = voteShift(fineBase, reference, scale);
      if (vote.peak > best.peak) best = { scale, ...vote };
    }
  }

  // Scored on the whole file, so the number means the same as the plain one.
  const final = best.scale === 1 ? plain : voteShift(base, reference, best.scale);
  if (plain.peak >= final.peak - IDENTITY_MARGIN) return { scale: 1, shiftMs: plain.shiftMs, peak: plain.peak, identityPeak: plain.peak };
  return { scale: best.scale, shiftMs: final.shiftMs, peak: final.peak, identityPeak: plain.peak };
}

/** True when a fit changes nothing worth changing (under ~0.3 s anywhere in an episode). */
export const isIdentity = (fit) => !fit || (Math.abs(fit.scale - 1) < 0.0002 && Math.abs(fit.shiftMs) < 300);
