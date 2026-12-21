// Which release a file name belongs to, as far as it says - used only to
// ORDER files, never to decide a timing.
//
// The one thing a name tells reliably is the release group: the fansub tag in
// front ("[Fansubs] Show - 10 (1080p).mkv") or the scene tag at the end
// ("Show.S01E11.1080p.WEB-DL.H.264-SCENE.mkv"). A subtitle carrying the
// played file's group was made for that release. Anything less is no match:
// "BluRay" in two names says little - the viewer's BD file and a BluRay
// English file made for another release shared it, and that English file ran
// 55 s early on his episode (18.12.2026).

const EXTENSIONS = /\.(srt|ass|ssa|sub|vtt|mkv|mp4|avi|m4v|webm)$/i;
const LANGUAGE_SUFFIX = /\.(?:[a-z]{2,3})(?:[-_][a-z]{2,4})?$/i; // ".en", ".heb", ".zh-CN"
const TRAILING_TAGS = /(\s*[[(][^\])]*[\])])+$/; // " (1080p) [0A1B2C3D]"
const LEADING_TAG = /^\s*\[([^\]]{2,40})\]/;
const TRAILING_GROUP = /-([A-Za-z0-9]{2,20})$/;
const BRACKETED_GROUP = /-\[([^\]]{2,20})\]$/; // "...x264-[YTS.MX]"

// Words that sit where a group would but are not one: languages and subtitle
// kinds, and format words ("Blu-Ray", "WEB-DL", "...-x264") - a shared format
// is exactly the kind of match that must never count.
const NOT_A_GROUP = new Set([
  'dl', 'rip', 'eng', 'en', 'heb', 'he', 'sub', 'subs', 'srt', 'hi', 'sdh', 'forced', 'cc', 'final',
  'ray', 'bluray', 'bdrip', 'brrip', 'web', 'webrip', 'webdl', 'hd', 'hdtv', 'hdrip', 'dvd', 'dvdrip', 'remux',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'xvid', 'divx', 'aac', 'ac3', 'dts', 'ddp', 'flac', 'opus',
  'hdr', 'sdr', 'dv', '10bit', '8bit', 'multi', 'dual', 'proper', 'repack', 'internal', 'uncut', 'extended',
]);
const looksLikeGroup = (word) =>
  !NOT_A_GROUP.has(word) && !/^\d+p$/.test(word) && !/^\d+$/.test(word) && !/^[0-9a-f]{8}$/.test(word);

const squash = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The name without extension or language code. */
function withoutSuffixes(name) {
  let bare = String(name || '').trim();
  for (let i = 0; i < 2; i++) bare = bare.replace(EXTENSIONS, '');
  return bare.replace(LANGUAGE_SUFFIX, '').trim();
}

/**
 * @param {string|undefined} name a video or subtitle file name, or a release name
 * @returns {string|null} the release group, squashed to lower-case letters and digits
 */
export function releaseGroup(name) {
  const named = withoutSuffixes(name);
  const bare = named.replace(TRAILING_TAGS, '').trim();
  const candidates = [LEADING_TAG.exec(bare)?.[1], BRACKETED_GROUP.exec(named)?.[1], TRAILING_GROUP.exec(bare)?.[1]]
    .filter(Boolean)
    .map(squash);
  return candidates.find((word) => word.length >= 2 && looksLikeGroup(word)) || null;
}

/** A listed subtitle's group: OpenSubtitles' own field when it has one, else read from the name. */
const groupOfSubtitle = (sub) =>
  (typeof sub?.releaseGroup === 'string' && squash(sub.releaseGroup)) || releaseGroup(subtitleName(sub));

/** The played file's name from Stremio's segment ("filename=..&videoHash=.."), still URL-encoded. */
export function playedFileName(extra) {
  if (!extra) return '';
  try {
    return new URLSearchParams(extra).get('filename') || '';
  } catch {
    return '';
  }
}

/** What a listed subtitle calls its release: OpenSubtitles' fields, or a language site's name. */
export const subtitleName = (sub) => sub?.movieReleaseName || sub?.subtitleFileName || sub?.name || '';

/**
 * Order: made for the exact file (hash), then made for the played release
 * (same group), then everything else - each group keeping its given order.
 * @param {Array<object>} subtitles in their current order
 * @param {string} playedName the played file's name ('' when unknown)
 */
export function byRelease(subtitles, playedName) {
  const group = releaseGroup(playedName);
  const tier = (sub) => (sub.m === 'h' ? 0 : group && groupOfSubtitle(sub) === group ? 1 : 2);
  return subtitles
    .map((sub, index) => ({ sub, index, tier: tier(sub) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map(({ sub }) => sub);
}
