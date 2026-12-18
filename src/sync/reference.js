// Which files carry the timing of the video being played?
//
//   1. a file OpenSubtitles matched to the played file's hash (m:"h") - it
//      was made for exactly this file - plus the files that agree with it;
//   2. otherwise the group most files agree on (consensus.js);
//   3. otherwise nothing is known, and nothing is changed.

import { voteShift } from './vote.js';
import { findConsensus } from './consensus.js';
import { isUsable } from './usable.js';

const HASH_AGREE_PEAK = 0.35;
const HASH_AGREE_SHIFT_MS = 1_500;

/**
 * @param {Array<{id:string, lang:string, hash:boolean, starts:number[]}>} files
 * @returns {{kind:'hash'|'consensus', members:Array<object>, votes:number} | null}
 */
export function chooseReference(files) {
  const usable = files.filter(isUsable);
  const hashed = usable.filter((f) => f.hash);
  if (hashed.length) {
    const members = usable.filter((f) => {
      if (f.hash) return true;
      return hashed.some((h) => {
        const vote = voteShift(h.starts, f.starts, 1, { windowMs: 5_000 });
        return vote.peak >= HASH_AGREE_PEAK && Math.abs(vote.shiftMs) <= HASH_AGREE_SHIFT_MS;
      });
    });
    return { kind: 'hash', members, votes: members.length };
  }

  const consensus = findConsensus(files);
  return consensus ? { kind: 'consensus', members: consensus.members, votes: consensus.votes } : null;
}
