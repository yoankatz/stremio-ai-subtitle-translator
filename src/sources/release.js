// What release a video file is, read from its name, and how well a subtitle's
// release name fits it.
//
// Stremio tells subtitle addons the name of the file being played (for a
// torrent, the file inside it), plus the OpenSubtitles hash and size. Subtitle
// sources name each file after the release it was made for. Two files of the
// same release group and source almost always share their timing; a WEB file
// and a Blu-ray file of the same film often do not (different intros, studio
// logos, frame rates), and an extended cut never matches a theatrical one.

const SOURCE_PATTERNS = [
  ['cam', /\b(cam|hdcam|camrip|ts|hdts|telesync|tc|telecine|hdtc)\b/],
  ['bluray', /\b(blu ?ray|bluray|bd|bdrip|brrip|bdremux|remux|bd25|bd50|bdmv)\b/],
  ['web', /\b(web|webdl|web dl|webrip|web rip|webhd|amzn|nf|dsnp|hmax|atvp)\b/],
  ['hdtv', /\b(hdtv|pdtv|sdtv|dsr|dsrip|tvrip|hdtvrip)\b/],
  ['dvd', /\b(dvd|dvdrip|dvdscr|dvd5|dvd9|r5|dvdr)\b/],
];

// Streaming-service tags. Words that also occur in titles ("It", "Red") are
// left out on purpose: a title word must not read as a service.
const SERVICES = ['amzn', 'nf', 'dsnp', 'hmax', 'max', 'atvp', 'hulu', 'pcok', 'pmtp', 'stan', 'cr', 'hbo', 'roku', 'sho', 'strp', 'vudu'];

const EDITIONS = [
  ['extended', /\b(extended|ext)\b/],
  ['unrated', /\b(unrated|uncut|uncensored)\b/],
  ['directors', /\b(directors|director s|dc)\b/],
  ['theatrical', /\b(theatrical)\b/],
  ['imax', /\b(imax)\b/],
  ['remastered', /\b(remastered)\b/],
  ['special', /\b(special edition|se)\b/],
];

const NOISE = new Set(['x264', 'x265', 'h264', 'h265', 'h', '264', '265', 'hevc', 'avc', 'xvid', 'divx', 'aac', 'ac3', 'dts', 'ddp', 'dd', 'atmos', 'truehd', 'ma', 'hdr', 'hdr10', 'dv', 'sdr', '10bit', '8bit', 'mkv', 'mp4', 'avi', 'srt', 'sub', 'eng', 'heb', 'en', 'he', 'proper', 'repack', 'internal', 'rerip']);

const stripExtension = (name) => name.replace(/\.(mkv|mp4|avi|m4v|ts|wmv|mov|srt|ass|ssa|vtt|sub)$/i, '');

/** Release group: the tag after the last dash, e.g. "...x264-REFiNED" -> "refined". */
function groupOf(name) {
  const clean = stripExtension(name).replace(/\[[^\]]*\]\s*$/, '').trim();
  const m = /-\s*([A-Za-z0-9]+)\s*$/.exec(clean);
  return m ? m[1].toLowerCase() : '';
}

/**
 * @param {string} name a file or release name, e.g. "Show.S05E03.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX.mkv"
 * @returns {{name:string, group:string, source:string, service:string, editions:string[], resolution:string, tokens:Set<string>}}
 */
export function parseRelease(name) {
  const raw = String(name || '').replace(/^\[[A-Z]+\]/, ''); // "[WIZDOM]..." source tags
  const flat = ` ${stripExtension(raw).toLowerCase().replace(/[._\-()[\]{}+,]+/g, ' ').replace(/\s+/g, ' ')} `;
  const source = SOURCE_PATTERNS.find(([, re]) => re.test(flat))?.[0] || '';
  const service = SERVICES.find((s) => flat.includes(` ${s} `)) || '';
  const editions = EDITIONS.filter(([, re]) => re.test(flat)).map(([edition]) => edition);
  const resolution = /\b(2160p|1080p|720p|576p|480p|4k)\b/.exec(flat)?.[1] || '';
  const tokens = new Set(flat.trim().split(' ').filter((t) => t.length > 1 && !NOISE.has(t)));
  return { name: raw, group: groupOf(raw), source, service, editions, resolution, tokens };
}

const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
};

/**
 * How well a subtitle made for release `sub` should fit the video `video`.
 * Positive = likely the same timing, negative = likely different.
 */
export function releaseScore(video, sub) {
  if (!video || !sub) return 0;
  let score = 0;
  if (video.group && sub.group && video.group === sub.group) score += 6;
  if (video.source && sub.source) {
    if (video.source === sub.source) score += 3;
    else score -= video.source === 'cam' || sub.source === 'cam' ? 5 : 3;
  }
  if (video.service && sub.service) score += video.service === sub.service ? 2 : -1;
  const editionClash = video.editions.some((e) => !sub.editions.includes(e)) || sub.editions.some((e) => !video.editions.includes(e));
  if (editionClash) score -= 4;
  if (video.resolution && video.resolution === sub.resolution) score += 0.5;
  return score + 2 * jaccard(video.tokens, sub.tokens);
}

/**
 * True when a file of release `sub` is very likely timed exactly like the
 * video: same release group, or same source and service with no edition clash.
 */
export function strongMatch(video, sub) {
  if (!video || !sub) return false;
  const editionsEqual = video.editions.length === sub.editions.length && video.editions.every((e) => sub.editions.includes(e));
  if (!editionsEqual) return false;
  if (video.group && video.group === sub.group && (!video.source || !sub.source || video.source === sub.source)) return true;
  return Boolean(video.source && video.source === sub.source && video.service && video.service === sub.service);
}

/**
 * Reads Stremio's extra segment ("filename=..&videoHash=..&videoSize=..").
 * @param {string|undefined} extra still URL-encoded, as the router passes it
 * @returns {{filename:string, videoHash:string, videoSize:string, release:ReturnType<typeof parseRelease>|null}}
 */
export function readExtra(extra) {
  const params = new URLSearchParams(String(extra || ''));
  const filename = params.get('filename') || '';
  return {
    filename,
    videoHash: params.get('videoHash') || '',
    videoSize: params.get('videoSize') || '',
    release: filename ? parseRelease(filename) : null,
  };
}

/** The release name a listed subtitle was made for, whatever source it came from. */
export function subtitleReleaseName(sub) {
  return sub.movieReleaseName || sub.subtitleFileName || sub.name || '';
}
