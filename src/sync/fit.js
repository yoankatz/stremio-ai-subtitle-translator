// Fits a subtitle file's timing onto a reference file that is known to match
// the video being played (made for that exact release), and rewrites its
// times to match.
//
// Three kinds of drift are handled, the same ones the alass tool handles:
//   - a constant shift (another release starts a few seconds or a minute later)
//   - a different frame rate (25 fps PAL vs 23.976 / 24 fps): a growing drift
//   - cuts in the middle (ad breaks, a recap removed): the shift changes
//     part-way, so after the global fit each stretch of ~40 lines is fitted again.
//
// Measured on real files (29.11.2026): the same release scores 0.50-0.65, a
// different release that lines up after a shift 0.30-0.40, unrelated timing
// 0.18-0.25. MIN_FIT sits above the unrelated range.

import { srtTimeToMs } from '../srt/timeMs.js';
import { toSrtTime } from '../srt/time.js';
import { parseSubtitles } from '../srt/parse.js';
import { buildSrt } from '../srt/build.js';

export const MIN_FIT = 0.3;
export const FPS_SCALES = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25];
// A reference read from only the opening minutes of the file (the helper reads
// 6 minutes) cannot tell 24 from 23.976 fps (0.1%: 0.4 s over 6 minutes); a
// fit from 8 minutes picked the wrong one and drifted 2 s by the end
// (05.12.2026). Such a reference only chooses among the clear PAL ratios.
const COARSE_SCALES = [1, 25 / 23.976, 23.976 / 25, 25 / 24, 24 / 25];
const PARTIAL_REF_SHARE = 0.6;

const BIN_MS = 100;
const GLOBAL_WINDOW_MS = 120_000;
const BLOCK_CUES = 40;
const BLOCK_WINDOW_MS = 60_000;
const BLOCK_MIN_PEAK = 0.5;
const BLOCK_MIN_DELTA_MS = 400;
const NEIGHBOUR_AGREE_MS = 300;
const SPLIT_COST = 2.5;
const MATCH_TOLERANCE_MS = 150;

/** Sorted cue start times (ms) of a parsed file. */
export const startsOf = (cues) =>
  cues
    .map((c) => srtTimeToMs(c.start))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

/**
 * The shift (other minus base) most base times agree on.
 * @param {number[]} base sorted
 * @param {number[]} other sorted
 * @returns {{deltaMs:number, peak:number}} peak = share of base times matched under that shift
 */
export function votePeak(base, other, windowMs) {
  const votes = new Map();
  let from = 0;
  for (const b of base) {
    while (from < other.length && other[from] < b - windowMs) from++;
    for (let k = from; k < other.length && other[k] <= b + windowMs; k++) {
      const bin = Math.round((other[k] - b) / BIN_MS);
      votes.set(bin, (votes.get(bin) || 0) + 1);
    }
  }
  let best = 0;
  let bestScore = 0;
  for (const bin of votes.keys()) {
    const score = (votes.get(bin - 1) || 0) + votes.get(bin) + (votes.get(bin + 1) || 0);
    if (score > bestScore || (score === bestScore && Math.abs(bin) < Math.abs(best))) {
      best = bin;
      bestScore = score;
    }
  }
  return { deltaMs: best * BIN_MS, peak: base.length ? Math.min(1, bestScore / base.length) : 0 };
}

/** Share of reference times that have a candidate time within the tolerance. */
function matchedShare(ref, cand) {
  if (!ref.length || !cand.length) return 0;
  let j = 0;
  let matched = 0;
  for (const r of ref) {
    while (j < cand.length && cand[j] < r - MATCH_TOLERANCE_MS) j++;
    if (j < cand.length && Math.abs(cand[j] - r) <= MATCH_TOLERANCE_MS) matched++;
  }
  return matched / ref.length;
}

/** Maps an original candidate time to the reference's time line. */
export function mapTime(fit, ms) {
  let delta = 0;
  for (const block of fit.blocks) {
    if (block.fromMs <= ms) delta = block.deltaMs;
    else break;
  }
  return Math.max(0, Math.round(ms * fit.scale - fit.offsetMs + delta));
}

export const isIdentity = (fit) => fit.scale === 1 && Math.abs(fit.offsetMs) < MATCH_TOLERANCE_MS && fit.blocks.length === 0;

/**
 * @param {number[]} ref sorted start times of the reference (matches the video)
 * @param {number[]} cand sorted start times of the file to fit
 * @returns {{scale:number, offsetMs:number, blocks:Array<{fromMs:number, deltaMs:number}>, peak:number, globalPeak:number}}
 *   peak = share of reference lines that land on a candidate line after the fit.
 */
export function computeFit(ref, cand) {
  const none = { scale: 1, offsetMs: 0, blocks: [], peak: 0, globalPeak: 0 };
  if (ref.length < 10 || cand.length < 10) return none;

  // 1. Frame rate and constant shift.
  const partial = ref[ref.length - 1] < cand[cand.length - 1] * PARTIAL_REF_SHARE;
  let global = { scale: 1, offsetMs: 0, peak: 0 };
  for (const scale of partial ? COARSE_SCALES : FPS_SCALES) {
    const scaled = cand.map((t) => t * scale);
    const { deltaMs, peak } = votePeak(ref, scaled, GLOBAL_WINDOW_MS);
    if (peak > global.peak + 0.01) global = { scale, offsetMs: deltaMs, peak };
  }
  if (global.peak === 0) return none;

  // 2. Cuts: fit each stretch of lines again around the global fit.
  const moved = cand.map((t) => t * global.scale - global.offsetMs);
  const raw = [];
  for (let i = 0; i < moved.length; i += BLOCK_CUES) {
    const block = moved.slice(i, i + BLOCK_CUES);
    if (block.length < BLOCK_CUES / 2) {
      raw.push({ fromMs: cand[i], deltaMs: 0, peak: 0 });
      continue;
    }
    const { deltaMs, peak } = votePeak(block, ref, BLOCK_WINDOW_MS);
    raw.push({ fromMs: cand[i], deltaMs, peak });
  }
  // A block's own shift counts only when it is clear and a neighbour agrees:
  // a real cut moves everything after it, a lone block is noise.
  const solid = (b) => b && b.peak >= BLOCK_MIN_PEAK && Math.abs(b.deltaMs) >= BLOCK_MIN_DELTA_MS;
  const agrees = (a, b) => solid(b) && Math.abs(a.deltaMs - b.deltaMs) <= NEIGHBOUR_AGREE_MS;
  const blockDelta = raw.map((b, i) => (solid(b) && (agrees(b, raw[i - 1]) || agrees(b, raw[i + 1])) ? b.deltaMs : 0));

  // A cut rarely falls on a block edge, so the shift is chosen per line: the
  // run of shifts that lands the most lines on reference lines, where every
  // change of shift costs as much as SPLIT_COST missed lines (the "split
  // penalty" of the alass tool). A line that lands on some reference line by
  // chance cannot break a run on its own. Each line may only take its own
  // block's shift or a neighbouring block's.
  const nearRef = (t) => {
    let lo = 0;
    let hi = ref.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ref[mid] < t - MATCH_TOLERANCE_MS) lo = mid + 1;
      else if (ref[mid] > t + MATCH_TOLERANCE_MS) hi = mid - 1;
      else return true;
    }
    return false;
  };
  const states = [...new Set(blockDelta)];
  const cost = (i, delta) => {
    const k = Math.floor(i / BLOCK_CUES);
    if (delta !== blockDelta[k] && delta !== blockDelta[k - 1] && delta !== blockDelta[k + 1]) return 1000;
    return nearRef(moved[i] + delta) ? 0 : 1;
  };
  let lineDelta = moved.map((_, i) => blockDelta[Math.floor(i / BLOCK_CUES)]);
  if (states.length > 1) {
    let prev = states.map((s) => cost(0, s));
    const back = [];
    for (let i = 1; i < moved.length; i++) {
      const cur = new Array(states.length);
      const from = new Array(states.length);
      for (let j = 0; j < states.length; j++) {
        let best = Infinity;
        let arg = j;
        for (let q = 0; q < states.length; q++) {
          const v = prev[q] + (q === j ? 0 : SPLIT_COST);
          if (v < best) {
            best = v;
            arg = q;
          }
        }
        cur[j] = best + cost(i, states[j]);
        from[j] = arg;
      }
      back.push(from);
      prev = cur;
    }
    let state = prev.indexOf(Math.min(...prev));
    lineDelta = new Array(moved.length);
    for (let i = moved.length - 1; i >= 0; i--) {
      lineDelta[i] = states[state];
      if (i > 0) state = back[i - 1][state];
    }
  }

  const blocks = [];
  let current = 0;
  lineDelta.forEach((delta, i) => {
    if (delta !== current) {
      blocks.push({ fromMs: cand[i], deltaMs: delta });
      current = delta;
    }
  });

  const fit = { scale: global.scale, offsetMs: global.offsetMs, blocks, globalPeak: global.peak };
  const withBlocks = matchedShare(ref, cand.map((t) => mapTime({ ...fit, peak: 0 }, t)).sort((a, b) => a - b));
  const withoutBlocks = matchedShare(ref, cand.map((t) => mapTime({ ...fit, blocks: [] }, t)).sort((a, b) => a - b));
  // Keep the block corrections only if they actually help.
  if (withBlocks + 0.01 < withoutBlocks || blocks.length === 0) return { ...fit, blocks: [], peak: Math.max(withoutBlocks, 0) };
  return { ...fit, peak: withBlocks };
}

/** computeFit on two raw subtitle files. */
export function fitFiles(refRaw, candRaw) {
  return computeFit(startsOf(parseSubtitles(refRaw)), startsOf(parseSubtitles(candRaw)));
}

const msToSrt = (ms) => {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const milli = ms % 1000;
  const pad = (n, w) => String(n).padStart(w, '0');
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(milli, 3)}`;
};

const TIMING_LINE = /^(\s*)(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}|\d{1,2}:\d{2}[,.]\d{1,3})(\s*-->\s*)(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}|\d{1,2}:\d{2}[,.]\d{1,3})(.*)$/;

/**
 * Rewrites only the times of an SRT file and leaves every other byte of the
 * text as it was (styling, the right-to-left punctuation habits of Hebrew
 * files). Other formats are rebuilt as plain SRT.
 */
export function applyFit(raw, fit) {
  const text = raw.replace(/^﻿/, '');
  const isSrt = !/^WEBVTT/.test(text) && !/^\[Script Info\]/im.test(text) && TIMING_LINE.test(text.split(/\r?\n/).find((l) => l.includes('-->')) || '');
  if (!isSrt) {
    const cues = parseSubtitles(text).map((c) => {
      const start = srtTimeToMs(c.start);
      const end = srtTimeToMs(c.end);
      const s = mapTime(fit, start);
      return { start: msToSrt(s), end: msToSrt(Math.max(s + 1, s + Math.round((end - start) * fit.scale))), text: c.text };
    });
    return buildSrt(cues);
  }
  return text
    .split(/(\r?\n)/)
    .map((line) => {
      const m = TIMING_LINE.exec(line);
      if (!m) return line;
      const start = srtTimeToMs(toSrtTime(m[2]) || '');
      const end = srtTimeToMs(toSrtTime(m[4]) || '');
      if (!Number.isFinite(start) || !Number.isFinite(end)) return line;
      const s = mapTime(fit, start);
      const e = Math.max(s + 1, s + Math.round((end - start) * fit.scale));
      return `${m[1]}${msToSrt(s)}${m[3]}${msToSrt(e)}${m[5]}`;
    })
    .join('');
}
