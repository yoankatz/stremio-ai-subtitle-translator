import test from 'node:test';
import assert from 'node:assert/strict';
import { fromRunning, regularEpisodes, runningAlternatives, toRunning } from '../src/stremio/runningEpisode.js';
import { mergeSourceLists } from '../src/sources/languageSources.js';
import { pickExisting } from '../src/sources/existingTranslations.js';
import { decodeSubtitleBytes } from '../src/srt/decodeBytes.js';

test('file bytes: UTF-8 when valid, otherwise the code page of the file\'s language', () => {
  const shalom = '\u05e9\u05dc\u05d5\u05dd';
  const utf8 = new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\n${shalom}\n`);
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
  const cp1255 = new Uint8Array([0x31, 0x0a, 0xf9, 0xec, 0xe5, 0xed, 0x0a]);
  assert.ok(decodeSubtitleBytes(utf8, 'heb').includes(shalom));
  assert.ok(decodeSubtitleBytes(withBom, 'heb').startsWith('1\n'), 'the byte-order mark is dropped');
  assert.equal(decodeSubtitleBytes(cp1255, 'heb'), `1\n${shalom}\n`);
  // Unknown language: Western code page, never a crash.
  assert.equal(decodeSubtitleBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), undefined), 'caf\u00e9');
});

// --- running episode numbers -------------------------------------------------

/** A catalogue episode list: seasons of the given lengths, plus specials. */
const catalogue = (...lengths) => [
  { season: 0, episode: 1 },
  ...lengths.flatMap((count, s) => Array.from({ length: count }, (_, e) => ({ season: s + 1, episode: e + 1 }))),
];

test('running number: season 2 episode 1 of a 32-episode first season is episode 33', () => {
  // As Naruto Shippuden is listed on OpenSubtitles (checked 18.12.2026: running
  // 33 = "The New Target" = season 2 episode 1; running 100 = season 5 episode 12).
  const videos = catalogue(32, 21, 18, 17, 24);
  const episodes = regularEpisodes(videos);
  assert.equal(toRunning(episodes, 2, 1), 33);
  assert.deepEqual(fromRunning(episodes, 100), { season: 5, episode: 12 });
  assert.deepEqual(runningAlternatives({ imdbId: 'tt0988824', season: 2, episode: 1 }, videos), ['tt0988824:1:33']);
});

test('running number: "season 1, episode 25" of a 12-episode first season is found in season 2+', () => {
  const videos = catalogue(12, 13, 13);
  assert.deepEqual(runningAlternatives({ imdbId: 'tt1', season: 1, episode: 25 }, videos), ['tt1:2:13']);
  // Within season 1 there is nothing else to try.
  assert.deepEqual(runningAlternatives({ imdbId: 'tt1', season: 1, episode: 5 }, videos), []);
});

test('running number: a gap before the episode gives no answer, rather than the wrong episode', () => {
  const videos = catalogue(12, 13).filter((v) => !(v.season === 1 && v.episode === 7));
  assert.deepEqual(runningAlternatives({ imdbId: 'tt1', season: 2, episode: 1 }, videos), []);
  assert.equal(fromRunning(regularEpisodes(videos), 14), null);
  // A missing season counts as a gap too.
  const noSeason2 = catalogue(12, 13, 13).filter((v) => v.season !== 2);
  assert.deepEqual(runningAlternatives({ imdbId: 'tt1', season: 3, episode: 1 }, noSeason2), []);
});

test('running number: specials and repeats in the catalogue do not shift the count', () => {
  const videos = [...catalogue(3, 2), { season: 1, episode: 2 }, { season: 0, episode: 9 }, { season: 2, number: 1 }];
  assert.deepEqual(runningAlternatives({ imdbId: 'tt1', season: 2, episode: 2 }, videos), ['tt1:1:5']);
});

// --- Hebrew sources ------------------------------------------------------------

test('language sources: each site\'s best file first, a release mirrored on two sites once', () => {
  const wizdom = [
    { url: 'https://w/1', name: 'Show.S01E01.720p.WEB-GRP', origin: 'wizdom' },
    { url: 'https://w/2', name: 'Show.S01E01.HDTV-OLD', origin: 'wizdom' },
  ];
  const ktuvit = [
    { url: 'https://k/1', name: 'show.s01e01.720p.web-grp', origin: 'ktuvit' },
    { url: 'https://k/2', name: 'Show.S01E01.1080p.BluRay-X', origin: 'ktuvit' },
  ];
  assert.deepEqual(mergeSourceLists([wizdom, ktuvit]).map((f) => f.url), ['https://w/1', 'https://w/2', 'https://k/2']);
  assert.deepEqual(mergeSourceLists([[], ktuvit]).map((f) => f.url), ['https://k/1', 'https://k/2']);
});

test('existing subtitles: the hash match, then the best file of each site, then the rest', () => {
  const open = [
    { url: 'https://s/he1', lang: 'heb' },
    { url: 'https://s/he2', lang: 'heb', m: 'h' },
  ];
  const extra = [
    { url: 'https://w/1', origin: 'wizdom' },
    { url: 'https://k/1', origin: 'ktuvit' },
    { url: 'https://w/2', origin: 'wizdom' },
  ];
  const picked = pickExisting(open, extra, { max: 3, codes: ['heb'] });
  assert.deepEqual(picked.map((s) => s.url), ['https://s/he2', 'https://w/1', 'https://k/1']);
  assert.deepEqual(picked.map((s) => s.origin), ['opensubtitles', 'wizdom', 'ktuvit']);
});
