import test from 'node:test';
import assert from 'node:assert/strict';
import { currentTrack, fileKey, getTrack, helperAlive, isPartialTrack, pendingForHelper, receiveTrack, requestFullTrack, requestTrack, sizeKey, trackGrowing, trackKeyFor, waitForMore, waitForTrack } from '../src/embedded/store.js';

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

test('the opening read in steps: each step reaches the waiting request, the last one is kept', async () => {
  const name = 'Steps.S01E01.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:1:1');
  pendingForHelper('tv-1');
  const step1 = '1\n00:00:05,000 --> 00:00:07,000\nfirst\n';
  const step2 = `${step1}\n2\n00:03:05,000 --> 00:03:07,000\nlater\n`;
  const waiting = waitForTrack(key, 5_000);
  await receiveTrack(key, { status: 'reading', filename: name, helper: 'tv-1' });
  assert.deepEqual(await receiveTrack(key, { status: 'ready', srt: step1, filename: name, partial: true, final: false, helper: 'tv-1' }), { ok: true, requested: true, partial: true });
  assert.equal(await waiting, step1, 'the first step is handed over at once');
  assert.ok(trackGrowing(key), 'more is coming');
  assert.ok(await isPartialTrack(key));
  const more = waitForMore(key, 5_000);
  await receiveTrack(key, { status: 'ready', srt: step2, filename: name, partial: true, helper: 'tv-1' });
  assert.equal(await more, step2);
  assert.equal(trackGrowing(key), false, 'the last step ends the read');
  assert.equal(await getTrack(key), step2);
  assert.ok(await isPartialTrack(key), 'still only the opening of the file');
  assert.equal(await waitForMore(key, 50), null, 'nothing more to wait for');
});

test('the opening never replaces a whole track, and a read that stops drops its steps', async () => {
  const name = 'Whole.S01E02.1080p.BluRay.x264-GRP.mkv';
  const key = requestTrack({ filename: name }, 'tt8:1:2');
  pendingForHelper('pc');
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, helper: 'pc' });
  const opening = '1\n00:00:01,000 --> 00:00:02,000\nopening\n';
  await receiveTrack(key, { status: 'ready', srt: opening, filename: name, partial: true, helper: 'pc' });
  assert.equal(await getTrack(key), SRT, 'the whole track stays');
  assert.equal(await isPartialTrack(key), false);

  const other = 'Stopped.S01E03.720p.WEB-DL.H264-GRP.mp4';
  const otherKey = requestTrack({ filename: other }, 'tt8:1:3');
  pendingForHelper('pc');
  await receiveTrack(otherKey, { status: 'reading', filename: other, helper: 'pc' });
  await receiveTrack(otherKey, { status: 'ready', srt: opening, filename: other, partial: true, final: false, helper: 'pc' });
  assert.equal(await getTrack(otherKey), opening);
  await receiveTrack(otherKey, { status: 'failed', filename: other, reason: 'stream ended', helper: 'pc' });
  assert.equal(trackGrowing(otherKey), false);
  assert.equal(await getTrack(otherKey), null, 'a half-read step is not kept');
});

test('the whole track is asked for again only by request, and offered with that mark', () => {
  const name = 'Full.S01E04.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:1:4');
  requestFullTrack(key);
  const item = pendingForHelper('tv-1').find((p) => p.key === key);
  assert.deepEqual(item, { key, filename: name, size: null, full: true });
});

test('a whole track the server asked for comes back marked, so it is translated at once', async () => {
  const name = 'Nothing.Fits.S02E01.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:2:1');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, partial: true, helper: 'tv-1' });
  requestFullTrack(key);
  assert.deepEqual(await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, helper: 'tv-1' }), { ok: true, requested: true, full: true });
  assert.equal(await isPartialTrack(key), false, 'the whole track replaced the opening');
});

test('a request for the whole track survives a helper that does not have the file', async () => {
  const name = 'Survives.S02E05.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:2:5');
  pendingForHelper('pc');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, partial: true, helper: 'tv-1' });
  requestFullTrack(key, { filename: name });
  await receiveTrack(key, { status: 'not-found', reason: 'not playing at home', helper: 'pc' });
  assert.deepEqual(pendingForHelper('tv-1').find((p) => p.key === key), { key, filename: name, size: null, full: true });
  // An opening read again meanwhile does not end the request for the whole track.
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, partial: true, helper: 'tv-1' });
  assert.equal(pendingForHelper('tv-1').find((p) => p.key === key)?.full, true);
  assert.deepEqual(await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, helper: 'tv-1' }), { ok: true, requested: true, full: true });
});

test('review 05.12 #1: the opening is never visible without its "opening only" mark', async () => {
  const name = 'Atomic.S03E01.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:3:1');
  pendingForHelper('tv-1');
  const opening = '1\n00:00:03,000 --> 00:00:05,000\nopening only\n';
  const storing = receiveTrack(key, { status: 'ready', srt: opening, filename: name, partial: true, helper: 'tv-1' });
  for (let i = 0; i < 50; i++) {
    if (currentTrack(key).srt === opening) assert.ok(await isPartialTrack(key), `visible but not marked (turn ${i})`);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await storing;
  assert.ok(await isPartialTrack(key));
});

test('review 05.12 #4: a step that arrives after its read finished is ignored', async () => {
  const name = 'Late.S03E02.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:3:2');
  pendingForHelper('tv-1');
  const whole = '1\n00:00:03,000 --> 00:00:05,000\nfirst\n\n2\n00:05:03,000 --> 00:05:05,000\nlast\n';
  const step = '1\n00:00:03,000 --> 00:00:05,000\nfirst\n';
  await receiveTrack(key, { status: 'ready', srt: whole, filename: name, partial: true, read: 'r1', seq: 3, helper: 'tv-1' });
  await receiveTrack(key, { status: 'ready', srt: step, filename: name, partial: true, final: false, read: 'r1', seq: 1, helper: 'tv-1' });
  assert.equal(await getTrack(key), whole, 'the finished opening stays');
  assert.equal(trackGrowing(key), false, 'nothing is waited for');
});

test('review 05.12 #6/#7: a read that stops drops its steps under every name and wakes the wait', async () => {
  const name = 'Stops.S03E03.720p.WEB-DL.H264-GRP.mp4';
  const size = '231231231';
  const key = requestTrack({ filename: name, videoSize: size }, 'tt8:3:3');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'reading', filename: name, helper: 'tv-1' });
  const step = '1\n00:00:03,000 --> 00:00:05,000\nfirst\n';
  await receiveTrack(key, { status: 'ready', srt: step, filename: name, size, partial: true, final: false, read: 'r2', helper: 'tv-1' });
  assert.ok(trackGrowing(sizeKey(size)), 'the size name is growing too');
  const waiting = waitForMore(sizeKey(size), 5_000);
  await receiveTrack(key, { status: 'failed', filename: name, reason: 'stream ended', helper: 'tv-1' });
  assert.equal(await waiting, null, 'the wait under the other name ends');
  assert.equal(trackGrowing(sizeKey(size)), false);
  assert.equal(await getTrack(sizeKey(size)), null);

  // A helper that went away mid-read: its steps are dropped, and the file is asked for again.
  const other = 'Gone.S03E04.720p.WEB-DL.H264-GRP.mp4';
  const otherKey = requestTrack({ filename: other }, 'tt8:3:4');
  await receiveTrack(otherKey, { status: 'ready', srt: step, filename: other, partial: true, final: false, helper: 'ghost' });
  assert.equal(trackGrowing(otherKey), false, 'a helper that never polled is not waited for');
  assert.equal(await getTrack(otherKey), null);
});

test('review 05.12 #9: a helper still looking for the file keeps the request open past the pickup time', async () => {
  const name = 'Looking.S03E05.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:3:5');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'looking', filename: name, helper: 'tv-1' });
  const waiting = waitForTrack(key, 15_000);
  const keepAlive = setInterval(() => pendingForHelper('tv-1'), 2_000);
  await new Promise((resolve) => setTimeout(resolve, 11_000)); // past the 10 s pickup time
  await receiveTrack(key, { status: 'reading', filename: name, helper: 'tv-1' });
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, partial: true, helper: 'tv-1' });
  clearInterval(keepAlive);
  assert.equal(await waiting, SRT);
});

test('review 05.12 round 2 #4: a second reader\'s step never replaces a complete opening', async () => {
  const name = 'Second.S03E06.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:3:6');
  pendingForHelper('a');
  pendingForHelper('b');
  const six = '1\n00:00:03,000 --> 00:00:05,000\nfirst\n\n2\n00:05:03,000 --> 00:05:05,000\nlast\n';
  await receiveTrack(key, { status: 'ready', srt: six, filename: name, partial: true, read: 'ra', helper: 'a' });
  const two = '1\n00:00:03,000 --> 00:00:05,000\nfirst\n';
  await receiveTrack(key, { status: 'ready', srt: two, filename: name, partial: true, final: false, read: 'rb', helper: 'b' });
  assert.equal(await getTrack(key), six, 'the complete opening stays');
  assert.equal(trackGrowing(key), false);
});

test('review 05.12 round 2 #2/#7: after a failed read the file is asked for again under its other name, and no step is left', async () => {
  const name = 'Alias.S03E07.720p.WEB-DL.H264-GRP.mp4';
  const size = '242424242';
  const key = requestTrack({ filename: name, videoSize: size }, 'tt8:3:7');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'reading', filename: name, helper: 'tv-1' });
  const step = '1\n00:00:03,000 --> 00:00:05,000\nfirst\n';
  await receiveTrack(key, { status: 'ready', srt: step, filename: name, size, partial: true, final: false, read: 'r7', helper: 'tv-1' });
  await receiveTrack(key, { status: 'failed', filename: name, reason: 'stream ended', helper: 'tv-1' });
  assert.equal(currentTrack(key).srt, null, 'no step left to fit a weak match on');
  assert.equal(currentTrack(sizeKey(size)).srt, null);
  const again = requestTrack({ filename: '', videoSize: size }, 'tt8:3:7');
  assert.equal(again, sizeKey(size));
  assert.ok(pendingForHelper('tv-1').some((p) => p.key === again), 'opening it by size asks for a new read');
});

test('a helper that has the file and finds no English track in it ends the wait for everyone', async () => {
  const name = 'NoTrack.S03E08.1080p.BluRay.x265-GRP.mkv';
  const key = requestTrack({ filename: name }, 'tt8:3:8');
  pendingForHelper('pc');
  pendingForHelper('tv-1');
  pendingForHelper('tv-2');
  const started = Date.now();
  const waiting = waitForTrack(key, 10_000);
  await receiveTrack(key, { status: 'reading', filename: name, helper: 'tv-2' });
  await receiveTrack(key, { status: 'not-found', filename: name, reason: 'no English text track in the file', noTrack: true, helper: 'tv-2' });
  assert.equal(await waiting, null);
  assert.ok(Date.now() - started < 1_500, 'no wait for the helpers on other devices');
});

test('a read that failed is asked for again when the file opens again', async () => {
  const name = 'Again.S05E01.720p.WEB-DL.H264-GRP.mkv';
  const key = requestTrack({ filename: name }, 'tt8:5:1');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'reading', filename: name, helper: 'tv-1' });
  await receiveTrack(key, { status: 'failed', filename: name, reason: 'another file was opened on this device', helper: 'tv-1' });
  assert.equal(pendingForHelper('tv-1').some((p) => p.key === key), false);
  // Opened again half a minute later (the player asks for the list twice per opening; that is not "again").
  requestTrack({ filename: name }, 'tt8:5:1');
  const realNow = Date.now;
  Date.now = () => realNow() + 31_000;
  try {
    requestTrack({ filename: name }, 'tt8:5:1');
    assert.equal(pendingForHelper('tv-1').some((p) => p.key === key), true, 'offered again');
  } finally {
    Date.now = realNow;
  }

  // A file known to have no English track is not read again.
  const none = 'NoEnglish.S05E02.1080p.BluRay.x265-GRP.mkv';
  const noneKey = requestTrack({ filename: none }, 'tt8:5:2');
  pendingForHelper('tv-1');
  await receiveTrack(noneKey, { status: 'not-found', filename: none, noTrack: true, helper: 'tv-1' });
  requestTrack({ filename: none }, 'tt8:5:2');
  assert.equal(pendingForHelper('tv-1').some((p) => p.key === noneKey), false);
});

test('review 05.12 round 5: a reopen keeps an open whole-track request, and "no track" survives a later "not here"', async () => {
  const name = 'FullKept.S06E01.720p.WEB-DL.H264-GRP.mp4';
  const key = requestTrack({ filename: name }, 'tt8:6:1');
  pendingForHelper('tv-1');
  await receiveTrack(key, { status: 'ready', srt: SRT, filename: name, partial: true, helper: 'tv-1' });
  requestFullTrack(key, { filename: name });
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try {
    requestTrack({ filename: name }, 'tt8:6:1');
    assert.equal(pendingForHelper('tv-1').find((p) => p.key === key)?.full, true, 'still asked for the whole track');
  } finally {
    Date.now = realNow;
  }

  const none = 'NoTrackKept.S06E02.1080p.BluRay.x265-GRP.mkv';
  const noneKey = requestTrack({ filename: none }, 'tt8:6:2');
  pendingForHelper('tv-1');
  pendingForHelper('pc');
  await receiveTrack(noneKey, { status: 'not-found', filename: none, noTrack: true, helper: 'tv-1' });
  await receiveTrack(noneKey, { status: 'not-found', filename: none, reason: 'not playing at home', helper: 'pc' });
  Date.now = () => realNow() + 60_000;
  try {
    requestTrack({ filename: none }, 'tt8:6:2');
    assert.equal(pendingForHelper('tv-1').some((p) => p.key === noneKey), false, 'not read again');
  } finally {
    Date.now = realNow;
  }
});
