// Existing target-language subtitles: judged against the played file's timing
// by the same rules as translation sources, and served moved only when sure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberText } from '../src/sources/fileCache.js';
import { existingVerdict } from '../src/sync/existingVerdict.js';
import { decodeExisting, encodeExisting } from '../src/sources/existingRef.js';
import { textFor } from '../src/routes/existingFile.js';
import { config } from '../src/config.js';

// --- synthetic files (timings only) -------------------------------------------

function episode(n, seed = 1) {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = [];
  let t = 20_000;
  for (let i = 0; i < n; i++) out.push(Math.round((t += 1_000 + rand() * 5_000)));
  return out;
}
const move = (starts, scale, shiftMs) => starts.map((t) => Math.round(t * scale + shiftMs));
const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = (ms) => `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
const srtOf = (starts) => starts.map((t, i) => `${i + 1}\n${clock(t)} --> ${clock(t + 1_500)}\nline ${i + 1}\n`).join('\n');

let n = 0;
/** A file the plan downloaded, and the same file primed in the download cache. */
function file(starts, lang = 'eng', extra = {}) {
  const url = `https://opensubtitles-v3.strem.io/test/${++n}.srt`;
  rememberText(url, srtOf(starts));
  return { url, lang, hash: false, starts, ...extra };
}

/** A plan as timingPlan() returns it, with what it was measured against. */
const planWith = (kind, members, files, incomplete = false, existingFiles = []) => ({
  reference: kind,
  chosen: null,
  verdicts: new Map(),
  incomplete,
  basis: { reference: { kind, members, votes: members.length }, files, existingFiles },
});

const played = episode(320, 7);

test('existing subtitle: two sites agreeing on another timing are left alone when the played file is not known', async () => {
  const majority = [file(played), file(played), file(played)];
  const otherRelease = move(played, 0.959, 1_000); // a PAL copy, nowhere in the listing
  const wizdom = file(otherRelease, 'heb');
  const ktuvit = file(otherRelease, 'heb');
  const plan = planWith('consensus', majority, majority, false, [wizdom, ktuvit]);
  assert.equal((await existingVerdict(plan, { url: wizdom.url, lang: 'heb' })).state, 'fits');
  // Alone, it agrees with nothing: it is moved onto the majority.
  const alone = planWith('consensus', majority, majority, false, [wizdom]);
  assert.equal((await existingVerdict(alone, { url: wizdom.url, lang: 'heb' })).state, 'moved');
  // A file the plan could not have for the moment holds every move back: the
  // file is served as published, and the player asks again soon.
  const missing = { url: 'https://opensubtitles-v3.strem.io/test/missing.srt', lang: 'heb', starts: [], missing: 'for-now' };
  const held = planWith('consensus', majority, majority, false, [wizdom, missing]);
  assert.deepEqual(await existingVerdict(held, { url: wizdom.url, lang: 'heb' }), { state: 'fits', fit: { scale: 1, shiftMs: 0 }, settled: false });
});

test('existing subtitle: made for the played file (hash match) is served as it is', async () => {
  const english = file(played, 'eng', { hash: true });
  const hebrew = file(played, 'heb');
  const plan = planWith('hash', [english], [english]);
  const verdict = await existingVerdict(plan, { url: hebrew.url, lang: 'heb' });
  assert.equal(verdict.state, 'fits');
  assert.ok(verdict.settled);
});

test('existing subtitle: another release, when the played file is known, is moved onto it', async () => {
  const english = file(played, 'eng', { hash: true });
  const otherRelease = move(played, 1, 3_200);
  const sibling = file(otherRelease, 'eng'); // the other release's own English file
  const hebrew = file(otherRelease, 'heb');
  const plan = planWith('hash', [english], [english, sibling]);
  const verdict = await existingVerdict(plan, { url: hebrew.url, lang: 'heb' });
  assert.equal(verdict.state, 'moved');
  assert.ok(Math.abs(verdict.fit.shiftMs + 3_200) <= 150, `shift ${verdict.fit.shiftMs}`);
  assert.ok(verdict.settled);
});

test('existing subtitle: without the played file known, a file with its own release is left alone', async () => {
  const majority = [file(played), file(played), file(played)];
  const otherRelease = move(played, 1, 3_200);
  const sibling = file(otherRelease, 'eng');
  const hebrew = file(otherRelease, 'heb');
  const plan = planWith('consensus', majority, [...majority, sibling]);
  const verdict = await existingVerdict(plan, { url: hebrew.url, lang: 'heb' });
  assert.equal(verdict.state, 'fits');
});

test('existing subtitle: made for something else entirely is set aside', async () => {
  const english = file(played, 'eng', { hash: true });
  const hebrew = file(episode(300, 99), 'heb'); // another episode
  const plan = planWith('hash', [english], [english]);
  assert.equal((await existingVerdict(plan, { url: hebrew.url, lang: 'heb' })).state, 'no-fit');
});

test('existing subtitle: a weak score is no proof - served as published, not set aside', async () => {
  const english = file(played, 'eng', { hash: true });
  // Lines split and merged differently: about a third of the starts shared.
  const regrouped = played.map((t, i) => (i % 3 === 0 ? t : t + 2_500 + (i % 7) * 400));
  const hebrew = file(regrouped, 'heb');
  const plan = planWith('hash', [english], [english]);
  const verdict = await existingVerdict(plan, { url: hebrew.url, lang: 'heb' });
  assert.equal(verdict.state, 'unknown');
  assert.ok(verdict.settled);
});

test('existing subtitle: while files are missing for the moment, nothing is moved or set aside', async () => {
  const english = file(played, 'eng', { hash: true });
  const moved = file(move(played, 1, 3_200), 'heb');
  const unrelated = file(episode(300, 99), 'heb');
  const plan = planWith('hash', [english], [english], true);
  const a = await existingVerdict(plan, { url: moved.url, lang: 'heb' });
  const b = await existingVerdict(plan, { url: unrelated.url, lang: 'heb' });
  assert.deepEqual([a.state, a.settled], ['fits', false]);
  assert.deepEqual([b.state, b.settled], ['unknown', false]);
});

test('existing subtitle: no plan or no reference means unknown, served as it is', async () => {
  assert.equal((await existingVerdict(null, { url: 'https://x.strem.io/a.srt', lang: 'heb' })).state, 'unknown');
  const noReference = { reference: null, chosen: null, verdicts: new Map(), incomplete: false };
  const verdict = await existingVerdict(noReference, { url: 'https://x.strem.io/a.srt', lang: 'heb' });
  assert.deepEqual([verdict.state, verdict.settled], ['unknown', true]);
});

test('existing subtitle: a move is made only on an SRT file whose lines it keeps', () => {
  const text = srtOf(played.slice(0, 40));
  const moved = textFor(text, { state: 'moved', fit: { scale: 1, shiftMs: -2_000 } });
  assert.notEqual(moved, text);
  assert.equal(moved.match(/-->/g).length, 40);
  assert.equal(textFor(text, { state: 'fits', fit: { scale: 1, shiftMs: 0 } }), text);
  const notSrt = '[Script Info]\nTitle: x\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,line\n';
  assert.equal(textFor(notSrt, { state: 'moved', fit: { scale: 1, shiftMs: -2_000 } }), notSrt);
});

test('existing subtitle links: only the sites the addon lists files from', () => {
  const ok = ['https://opensubtitles-v3.strem.io/subtitles/x.srt', `${config.wizdomBase}/srt/1.srt`, `${config.ktuvitBase}/srt/A/A.srt`];
  for (const url of ok) assert.equal(decodeExisting(encodeExisting(url), 'heb')?.url, url);
  for (const url of ['https://evil.example/x.srt', 'http://opensubtitles-v3.strem.io/x.srt', 'https://strem.io.evil.example/x.srt']) {
    assert.equal(decodeExisting(encodeExisting(url), 'heb'), null, url);
  }
  assert.equal(decodeExisting(encodeExisting(ok[0]), 'not a lang'), null);
});
