// OpenSubtitles' Stremio addon looks a video up two ways. Given the played
// file's fingerprint (videoHash + videoSize) it searches by episode; without
// one it goes by the series' IMDb id alone - and for new anime that finds
// nothing: one of the viewer's shows listed 7 files with the file's
// fingerprint, 7 with a made-up one, and 0 with none (18.12.2026).
//
// So when a list without a fingerprint comes back empty, it is asked again
// with a stand-in. That reaches the episode search; it cannot match a real
// file, and any "made for this exact file" mark it gets is dropped. Lists that
// already found files are left alone: for one film the stand-in found 37
// files where the plain ask found 244.

const STAND_IN = 'videoSize=123456789&videoHash=0123456789abcdef';

/** True when Stremio sent the played file's fingerprint. */
export const hasFingerprint = (extra) => /(^|&)videoHash=[^&]+/.test(String(extra || ''));

/** The same played-file segment with the stand-in fingerprint added. */
export const withStandIn = (extra) => (extra ? `${extra}&${STAND_IN}` : STAND_IN);

/** A stand-in matches no real file, so no file listed for it is the played file's own. */
export const withoutHashMarks = (subtitles) =>
  subtitles.map((s) => {
    if (s.m !== 'h') return s;
    const { m, ...rest } = s;
    return rest;
  });
