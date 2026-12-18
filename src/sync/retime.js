// Moves a subtitle file onto another timing: every time t becomes
// t*scale + shiftMs. Only the timing lines change; the text is left exactly
// as it was. Lines that would start before the video starts are dropped.

import { IDENTITY, isIdentity } from './fitTiming.js';

const TIMING = /^(\s*)(\d{1,2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2}),(\d{3})(.*)$/;

const toMs = (h, m, s, ms) => ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
const pad = (n, w = 2) => String(n).padStart(w, '0');
const toSrt = (ms) => {
  const t = Math.max(0, Math.round(ms));
  return `${pad(Math.floor(t / 3_600_000))}:${pad(Math.floor(t / 60_000) % 60)}:${pad(Math.floor(t / 1000) % 60)},${pad(t % 1000, 3)}`;
};

/** @returns {number} where time t belongs */
export const mapTime = (t, fit = IDENTITY) => t * fit.scale + fit.shiftMs;

/**
 * @param {string} srt an SRT file
 * @param {{scale:number, shiftMs:number}} fit
 * @returns {string} the same file on the new timing, cues renumbered
 */
export function retimeSrt(srt, fit) {
  if (isIdentity(fit)) return srt;

  const blocks = srt.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const kept = [];
  for (const block of blocks) {
    const lines = block.replace(/\n+$/, '').split('\n');
    const at = lines.findIndex((line) => TIMING.test(line));
    if (at < 0) continue;
    const m = TIMING.exec(lines[at]);
    const start = mapTime(toMs(m[2], m[3], m[4], m[5]), fit);
    const end = mapTime(toMs(m[6], m[7], m[8], m[9]), fit);
    if (end <= 0) continue; // the whole line falls before the video starts
    kept.push([`${toSrt(start)} --> ${toSrt(end)}`, ...lines.slice(at + 1)]);
  }
  return kept.map((lines, i) => `${i + 1}\n${lines.join('\n')}\n`).join('\n');
}

/**
 * Parsed cues ({start, end, text} with SRT time strings) on the new timing.
 * Used to line other-language hint files up with a source that is being moved.
 */
export function retimeCues(cues, fit) {
  if (isIdentity(fit)) return cues;
  const ms = (time) => {
    const m = /^(\d+):(\d{2}):(\d{2}),(\d{3})$/.exec(time);
    return m ? toMs(m[1], m[2], m[3], m[4]) : NaN;
  };
  return cues.map((cue) => ({ ...cue, start: toSrt(mapTime(ms(cue.start), fit)), end: toSrt(mapTime(ms(cue.end), fit)) }));
}

/** Short label for logs: "x0.9289 +54.5s" or "as is". */
export const describeFit = (fit) => (isIdentity(fit) ? 'as is' : `x${fit.scale.toFixed(4)} ${fit.shiftMs >= 0 ? '+' : ''}${(fit.shiftMs / 1000).toFixed(1)}s`);
