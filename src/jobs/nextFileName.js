// The next episode's file name, guessed from the one being played, for the
// next-episode job. The source chosen for a translation can depend on the
// played file's name (release ordering, and the Hebrew sites order their
// lists by it); a translation made ahead of time for another source than the
// one the player then asks for is wasted. Releases name their episodes the
// same way, so the next one is the same name with the episode number + 1:
//   Show.S02E05.1080p.WEB-DL-GROUP.mkv           -> ...S02E06...
//   [Group] Show - 10 (1080p) [0A1B2C3D].mkv     -> [Group] Show - 11 (1080p).mkv
// The bracketed checksum belongs to one file only, so it is dropped. Only the
// name is passed on: a fingerprint (hash, size) cannot be guessed.

const CHECKSUM = /\s*\[[0-9A-F]{8}\]/gi;

const bump = (digits) => String(Number(digits) + 1).padStart(digits.length, '0');

/** "S02E05" style, only when it names the played season and episode. */
function nextBySeasonEpisode(name, { season, episode }) {
  const re = /([Ss])(\d{1,2})([Ee])(\d{1,3})(?!\d)/;
  const found = re.exec(name);
  if (!found || Number(found[2]) !== season || Number(found[4]) !== episode) return null;
  return name.replace(re, (_, s, sn, e, ep) => `${s}${sn}${e}${bump(ep)}`);
}

/** Anime " - 10 " style, only when the number is the played episode. */
function nextByDash(name, { episode }) {
  const re = / - (\d{2,4})(?=v\d|[\s.(\[_]|$)/;
  const found = re.exec(name);
  if (!found || Number(found[1]) !== episode) return null;
  return name.replace(re, (_, ep) => ` - ${bump(ep)}`);
}

/**
 * @param {string|undefined} extra the played file's segment, still URL-encoded
 * @param {{season:number|null, episode:number|null}} parsed the played episode
 * @returns {string|undefined} a "filename=..." segment for the next episode, or undefined
 */
export function nextEpisodeExtra(extra, parsed) {
  if (!extra || parsed?.episode == null) return undefined;
  let name;
  try {
    name = new URLSearchParams(extra).get('filename');
  } catch {
    return undefined;
  }
  if (!name) return undefined;
  const next = (parsed.season != null && nextBySeasonEpisode(name, parsed)) || nextByDash(name, parsed);
  return next ? `filename=${encodeURIComponent(next.replace(CHECKSUM, ''))}` : undefined;
}
