// The basic measurement behind every timing decision: how well do two
// subtitle files agree on WHEN lines start, if one is shifted (and maybe
// stretched) onto the other?
//
// Only start times are compared, never text, so files in any two languages
// can be compared. Every start of one file votes for the shift that would put
// it on a nearby start of the other; the shift most starts agree on wins.

const BIN_MS = 100;
const WINDOW_MS = 120_000; // how far apart two timings may be (a missing opening, an extra recap)

// One histogram, reused: the speed search calls this hundreds of times per
// file, and a plain array is many times faster than a Map here.
let histogram = new Int32Array(0);

/**
 * @param {number[]} base cue start times in ms, sorted
 * @param {number[]} other cue start times in ms, sorted
 * @param {number} scale base times are multiplied by this before comparing
 * @param {{windowMs?:number}} [options]
 * @returns {{shiftMs:number, peak:number}} shift to add to base*scale to land on other;
 *   peak = share of the smaller file's lines that agree on it (0-1). Files of
 *   the same timing score 0.4-1.0, unrelated timings stay under 0.2.
 */
export function voteShift(base, other, scale = 1, { windowMs = WINDOW_MS } = {}) {
  if (!base.length || !other.length) return { shiftMs: 0, peak: 0 };

  const half = Math.ceil(windowMs / BIN_MS) + 1;
  const size = 2 * half + 1;
  if (histogram.length < size) histogram = new Int32Array(size);
  histogram.fill(0, 0, size);

  let from = 0;
  for (const start of base) {
    const t = start * scale;
    while (from < other.length && other[from] < t - windowMs) from++;
    for (let k = from; k < other.length && other[k] <= t + windowMs; k++) {
      histogram[Math.round((other[k] - t) / BIN_MS) + half]++;
    }
  }

  let best = -1;
  let bestScore = 0;
  for (let i = 1; i < size - 1; i++) {
    // Only bins that got votes are candidates; a true shift straddles bin
    // edges, so its neighbours count towards it. Ties go to the bin with more
    // votes of its own, then to the smaller shift.
    if (!histogram[i]) continue;
    const score = histogram[i - 1] + histogram[i] + histogram[i + 1];
    const better =
      score > bestScore ||
      (score === bestScore && (histogram[i] > histogram[best] || (histogram[i] === histogram[best] && Math.abs(i - half) < Math.abs(best - half))));
    if (better) {
      best = i;
      bestScore = score;
    }
  }
  if (best < 0) return { shiftMs: 0, peak: 0 };
  return { shiftMs: (best - half) * BIN_MS, peak: Math.min(1, bestScore / Math.min(base.length, other.length)) };
}
