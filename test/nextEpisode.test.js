// The next-episode job: the guessed next file name, and the list asked with a
// stand-in fingerprint when a list without one finds nothing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { nextEpisodeExtra } from '../src/jobs/nextFileName.js';
import { listOpenSubtitles } from '../src/sources/opensubtitlesV3.js';
import { hasFingerprint, withoutHashMarks, withStandIn } from '../src/sources/standInFingerprint.js';

const extraFor = (name, more = '') => `filename=${encodeURIComponent(name)}${more}`;
const nameOf = (extra) => new URLSearchParams(extra).get('filename');

test('next file name: S02E05 becomes S02E06, the rest of the name kept', () => {
  const next = nextEpisodeExtra(extraFor('Show.Name.S02E05.1080p.WEB-DL.x264-GROUP.mkv', '&videoSize=1&videoHash=ab'), { season: 2, episode: 5 });
  assert.equal(nameOf(next), 'Show.Name.S02E06.1080p.WEB-DL.x264-GROUP.mkv');
  assert.ok(!hasFingerprint(next), 'a fingerprint cannot be guessed and is not passed on');
});

test('next file name: anime " - 09 " numbering, checksum dropped, width kept', () => {
  const next = nextEpisodeExtra(extraFor('[Group] Some Show - 09 (1080p) [0A1B2C3D].mkv'), { season: 1, episode: 9 });
  assert.equal(nameOf(next), '[Group] Some Show - 10 (1080p).mkv');
});

test('next file name: a number that is not the played episode gives no guess', () => {
  assert.equal(nextEpisodeExtra(extraFor('Show.S01E03.mkv'), { season: 1, episode: 4 }), undefined);
  assert.equal(nextEpisodeExtra(extraFor('Movie 2049 - 1080p.mkv'), { season: 1, episode: 4 }), undefined);
  assert.equal(nextEpisodeExtra(undefined, { season: 1, episode: 4 }), undefined);
});

test('stand-in fingerprint: added only when missing, and its hash marks are dropped', () => {
  assert.ok(hasFingerprint('filename=x&videoSize=1&videoHash=abc'));
  assert.ok(!hasFingerprint('filename=x&videoSize=1'));
  assert.ok(hasFingerprint(withStandIn('filename=x')));
  assert.deepEqual(withoutHashMarks([{ url: 'a', m: 'h' }, { url: 'b', m: 'i' }]), [{ url: 'a' }, { url: 'b', m: 'i' }]);
});

test('listing: an empty list without a fingerprint is asked again with a stand-in; one with a fingerprint is not', async () => {
  const asked = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const found = String(url).includes('videoHash=') ? [{ url: 'https://subs.example/1.srt', lang: 'eng', m: 'h' }] : [];
    return new Response(JSON.stringify({ subtitles: found }), { status: 200 });
  };
  try {
    const listed = await listOpenSubtitles({ type: 'series', videoId: 'tt9999902:1:4' });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].m, undefined, 'never "made for this exact file"');
    assert.equal(asked.length, 2);

    asked.length = 0;
    await listOpenSubtitles({ type: 'series', videoId: 'tt9999902:1:5', extra: 'videoSize=1&videoHash=ab' });
    assert.equal(asked.length, 1, 'a real fingerprint is asked once');
  } finally {
    globalThis.fetch = original;
  }
});
