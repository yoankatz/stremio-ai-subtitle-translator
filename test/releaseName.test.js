// Release-name ordering: a file made for the played release comes right after
// files made for the exact file, and a shared source type is not a match.

import test from 'node:test';
import assert from 'node:assert/strict';
import { byRelease, playedFileName, releaseGroup } from '../src/sources/releaseName.js';
import { pickSources } from '../src/sources/pickSources.js';
import { pickExisting } from '../src/sources/existingTranslations.js';

test('release group: fansub tag in front, scene tag at the end, bracketed tag at the end', () => {
  assert.equal(releaseGroup('[Fansubs] Some Show - 10 (1080p) [0A1B2C3D].mkv'), 'fansubs');
  assert.equal(releaseGroup('[Erai-raws] Show - 05 [1080p][Multiple Subtitle].mkv'), 'erairaws');
  assert.equal(releaseGroup('Show.S01E11.1080p.WEB-DL.H.264-SceneGrp.mkv'), 'scenegrp');
  assert.equal(releaseGroup('Some.Movie.2019.1080p.BluRay.x264-SPARKS.eng.srt'), 'sparks');
  assert.equal(releaseGroup('The.Movie.1994.2160p.BluRay.x265-[YTS.MX]'), 'ytsmx');
});

test('release group: no group in the name gives none ("WEB-DL", a language code, a checksum)', () => {
  assert.equal(releaseGroup('Show.S01E03.720p.WEB-DL.en.srt'), null);
  assert.equal(releaseGroup('The.Movie.2019.WEB-DL.srt'), null);
  assert.equal(releaseGroup('Movie 2019 1080p'), null);
  assert.equal(releaseGroup('Movie.2019.1080p.Blu-Ray.mkv'), null);
  assert.equal(releaseGroup('Show.S01E01.1080p.WEB-x264.mkv'), null);
  assert.equal(releaseGroup('Show.S01E01.1080p.WEB-HEVC.srt'), null);
  assert.equal(releaseGroup(''), null);
  assert.equal(releaseGroup(undefined), null);
});

test('played file name comes from the encoded segment', () => {
  assert.equal(playedFileName(`filename=${encodeURIComponent('[Grp] A - 01 (1080p).mkv')}&videoSize=1`), '[Grp] A - 01 (1080p).mkv');
  assert.equal(playedFileName(undefined), '');
  assert.equal(playedFileName('videoSize=1'), '');
});

const played = 'Show.S01E04.1080p.BluRay.x264-AAA.mkv';
const listing = [
  { url: 'u1', lang: 'eng', movieReleaseName: 'Show.S01E04.1080p.BluRay.x264-BBB' }, // same source type, other group
  { url: 'u2', lang: 'eng', movieReleaseName: 'Show.S01E04.720p.WEB-DL-CCC' },
  { url: 'u3', lang: 'eng', movieReleaseName: 'Show.S01E04.720p.HDTV.x264-AAA' }, // same group
  { url: 'u4', lang: 'eng', m: 'h', movieReleaseName: 'whatever' }, // made for the exact file
];

test('sources: exact file first, then the played group, then the listing order; "BluRay" alone is no match', () => {
  assert.deepEqual(pickSources(listing, 4, ['heb'], played).map((s) => s.url), ['u4', 'u3', 'u1', 'u2']);
  // Without a played name the order is as before: exact file, then the listing.
  assert.deepEqual(pickSources(listing, 4, ['heb']).map((s) => s.url), ['u4', 'u1', 'u2', 'u3']);
});

test("sources: OpenSubtitles' own group field counts when the name has none", () => {
  const subs = [
    { url: 'a', lang: 'eng', movieReleaseName: '720p HDTV' },
    { url: 'b', lang: 'eng', movieReleaseName: '720p HDTV', releaseGroup: 'AAA' },
  ];
  assert.deepEqual(byRelease(subs, played).map((s) => s.url), ['b', 'a']);
});

test('existing subtitles: a Hebrew file of the played group moves up, after the exact ones', () => {
  const openSubtitles = [
    { url: 'h1', lang: 'heb', movieReleaseName: 'Show.S01E04.WEB-DL-ZZZ' },
    { url: 'h2', lang: 'heb', m: 'h', movieReleaseName: 'x' },
  ];
  const extra = [
    { url: 'w1', name: 'Show.S01E04.720p.WEB-DL-YYY', origin: 'wizdom' },
    { url: 'w2', name: 'Show.S01E04.1080p.BluRay-AAA', origin: 'wizdom' },
  ];
  const picked = pickExisting(openSubtitles, extra, { max: 3, codes: ['heb'], playedName: played });
  assert.deepEqual(picked.map((s) => s.url), ['h2', 'w2', 'w1']);
  assert.deepEqual(pickExisting(openSubtitles, extra, { max: 3, codes: ['heb'] }).map((s) => s.url), ['h2', 'w1', 'h1']);
});
