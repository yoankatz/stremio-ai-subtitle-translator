// Which timing is the right one when no file is known to belong to the
// played video? The one most files agree on.
//
// Subtitle files for one episode are usually made for a few releases (TV,
// Netflix, Blu-ray...) that share the same timing to within a second or so.
// A file made for an odd release - or a broken one - agrees with nobody.
// So: compare every pair of files without moving them, join the pairs that
// agree, and take the biggest group, provided it is a clear majority.

import { voteShift } from './vote.js';
import { isUsable } from './usable.js';

// Two files "agree" when this share of lines starts together...
const AGREE_PEAK = 0.35; // measured: true pairs 0.41-1.00, a broken file against the rest 0.12-0.14
// ...within this much of each other (two release timings of one episode
// were measured 0.1-1.2 s apart).
const AGREE_SHIFT_MS = 1_500;
const AGREE_WINDOW_MS = 5_000;
// Copies of one file (the same subtitle re-uploaded in another language
// label, or converted) must not outvote everybody else.
const DUPLICATE_PEAK = 0.95;
const DUPLICATE_SHIFT_MS = 300;

const MIN_VOTES = 3;

const agree = (a, b) => {
  const vote = voteShift(a.starts, b.starts, 1, { windowMs: AGREE_WINDOW_MS });
  return { ...vote, agree: vote.peak >= AGREE_PEAK && Math.abs(vote.shiftMs) <= AGREE_SHIFT_MS };
};

/** Groups indexes connected by `linked(i, j)`. */
function groups(count, linked) {
  const seen = new Array(count).fill(false);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (seen[i]) continue;
    const group = [];
    const stack = [i];
    seen[i] = true;
    while (stack.length) {
      const k = stack.pop();
      group.push(k);
      for (let j = 0; j < count; j++) if (!seen[j] && linked(k, j)) (seen[j] = true), stack.push(j);
    }
    out.push(group);
  }
  return out;
}

/**
 * @param {Array<{id:string, lang:string, starts:number[]}>} files downloaded files of one video
 * @returns {{members:Array<object>, votes:number, totalVotes:number} | null}
 *   members: the files of the agreeing group (duplicates included);
 *   null when no group is both big enough and a clear majority.
 */
export function findConsensus(files) {
  const usable = files.filter(isUsable);
  const n = usable.length;
  const pair = [];
  for (let i = 0; i < n; i++) {
    pair[i] = [];
    for (let j = 0; j < n; j++) pair[i][j] = i === j ? null : j < i ? pair[j][i] : agree(usable[i], usable[j]);
  }

  // One vote per set of near-identical copies.
  const isDuplicate = (i, j) => pair[i][j] && pair[i][j].peak >= DUPLICATE_PEAK && Math.abs(pair[i][j].shiftMs) <= DUPLICATE_SHIFT_MS;
  const copies = groups(n, isDuplicate);
  const voteOf = new Array(n);
  copies.forEach((set, v) => set.forEach((i) => (voteOf[i] = v)));

  const clusters = groups(n, (i, j) => pair[i][j]?.agree);
  const scored = clusters
    .map((members) => ({ members, votes: new Set(members.map((i) => voteOf[i])).size }))
    .sort((a, b) => b.votes - a.votes);

  const best = scored[0];
  const totalVotes = copies.length;
  if (!best || best.votes < MIN_VOTES || best.votes * 2 <= totalVotes) return null;
  return { members: best.members.map((i) => usable[i]), votes: best.votes, totalVotes };
}
