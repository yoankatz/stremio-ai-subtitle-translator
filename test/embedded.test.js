import test from 'node:test';
import assert from 'node:assert/strict';
import { fileKey, getTrack, helperAlive, pendingForHelper, receiveTrack, requestTrack, sizeKey, trackKeyFor, waitForTrack } from '../src/embedded/store.js';

const NAME = '[Anime Time] One Piece - 0385 - Arriving at Halfway Through the Grand Line! The Red Line.mkv';
const SRT = '1\n00:02:56,820 --> 00:02:59,320\nThe words he uttered\n';

test('an opened file is offered to the helper, and its track is waited for and stored', async () => {
  const key = requestTrack({ filename: NAME }, 'tt0388629:13:4');
  assert.equal(key, fileKey(NAME));
  assert.equal(fileKey(NAME.toUpperCase()), key, 'the key ignores letter case');
  assert.deepEqual(pendingForHelper().find((p) => p.key === key), { key, filename: NAME, size: null });
  assert.ok(helperAlive(), 'polling marks the helper as running');

  const waiting = waitForTrack(key, 5_000);
  const answer = await receiveTrack(key, { status: 'ready', srt: SRT });
  assert.deepEqual(answer, { ok: true, requested: true });
  assert.equal(await waiting, SRT);
  assert.equal(await getTrack(key), SRT);
  assert.equal(pendingForHelper().some((p) => p.key === key), false, 'no longer pending');
});

test('"no track" ends the wait at once, and unknown files are refused', async () => {
  const other = 'Show.S01E01.720p.HDTV-KILLERS.mkv';
  const key = requestTrack({ filename: other }, 'tt1:1:1');
  pendingForHelper();
  const waiting = waitForTrack(key, 5_000);
  await receiveTrack(key, { status: 'not-found', reason: 'not playing on this computer' });
  assert.equal(await waiting, null);

  assert.deepEqual(await receiveTrack(fileKey('never asked.mkv'), { status: 'ready', srt: SRT }), { ok: false, requested: false });
  // read ahead: accepted with its own name
  const ahead = 'Show.S01E02.720p.HDTV-KILLERS.mkv';
  assert.deepEqual(await receiveTrack(fileKey(ahead), { status: 'ready', srt: SRT, filename: ahead }), { ok: true, requested: false });
  assert.deepEqual(await receiveTrack('bad-key', { status: 'ready', srt: SRT }), { ok: false, requested: false });
});

test('a file known only by its size is asked for and stored under both keys', async () => {
  const size = '1873264512';
  assert.equal(trackKeyFor({ filename: '', videoSize: size }), sizeKey(size));
  assert.equal(trackKeyFor({ filename: '', videoSize: '' }), null);
  const key = requestTrack({ filename: '', videoSize: size }, 'tt0106379');
  assert.deepEqual(pendingForHelper().find((p) => p.key === key), { key, filename: null, size });
  const waiting = waitForTrack(key, 5_000);
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: 'Movie.1993.1080p.BluRay.x264-GRP.mkv', size });
  assert.equal(await waiting, SRT);
  assert.equal(await getTrack(fileKey('Movie.1993.1080p.BluRay.x264-GRP.mkv')), SRT, 'also found by name later');
});

test('with two helpers running, one "not here" does not end the wait', async () => {
  const name = 'Two.Helpers.S01E01.1080p.WEB-GRP.mkv';
  const key = requestTrack({ filename: name }, 'tt9:1:1');
  pendingForHelper('pc');
  pendingForHelper('tv-box');
  const waiting = waitForTrack(key, 5_000);
  await receiveTrack(key, { status: 'not-found', helper: 'pc' });
  assert.equal(pendingForHelper('pc').some((p) => p.key === key), false, 'not offered again to the helper that ruled it out');
  assert.equal(pendingForHelper('tv-box').some((p) => p.key === key), true, 'still offered to the other helper');
  await receiveTrack(key, { status: 'reading', helper: 'tv-box' });
  await receiveTrack(key, { status: 'not-found', helper: 'pc' }); // a late answer from the other helper
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, helper: 'tv-box' });
  assert.equal(await waiting, SRT);
});
