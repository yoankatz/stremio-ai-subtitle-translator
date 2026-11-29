import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseReference, planSubtitles } from '../src/sync/plan.js';
import { parseRelease, readExtra } from '../src/sources/release.js';

const FILE = 'Show.S01E01.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX.mkv';
const file = readExtra(`filename=${encodeURIComponent(FILE)}&videoHash=abc`);

const ok = async () => true;

const fitOf = (peaks) => async (ref, url) => {
  if (!(url in peaks)) throw new Error('download failed');
  const peak = peaks[url];
  return { fit: { scale: 1, offsetMs: peak === 1 ? 0 : 5000, blocks: [], peak }, candidateText: '' };
};

const found = (over = {}) => ({
  available: [
    { url: 'https://s/en-hash', lang: 'eng', m: 'h', movieReleaseName: 'Show.S01E01.1080p.WEB.H264-OTHER' },
    { url: 'https://s/en-2', lang: 'eng', movieReleaseName: 'Show.S01E01.720p.HDTV-KILLERS' },
    { url: 'https://s/he-1', lang: 'heb', movieReleaseName: 'Show.S01E01.720p.HDTV-KILLERS' },
  ],
  extra: [{ url: 'https://w/he-flux', lang: 'heb', name: 'Show.S01E01.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX' }],
  file,
  existing: [{ url: 'https://w/he-flux' }, { url: 'https://s/he-1' }],
  sources: [
    { url: 'https://s/en-hash', lang: 'eng' },
    { url: 'https://s/en-2', lang: 'eng' },
  ],
  ...over,
});

test('the reference is the hash match, English first; else a file of the same release', () => {
  const f = found();
  assert.equal(chooseReference(f.available, file.release, ['heb']).url, 'https://s/en-hash');
  const noHash = f.available.map(({ m, ...s }) => s);
  assert.equal(chooseReference(noHash, file.release, ['heb']), null);
  const sameRelease = [...noHash, { url: 'https://s/en-flux', lang: 'eng', movieReleaseName: 'Show.S01E01.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX' }];
  assert.deepEqual(chooseReference(sameRelease, file.release, ['heb']), { url: 'https://s/en-flux', lang: 'eng', why: 'release' });
});

test('the best fitting Hebrew file comes first, fitted; the one that does not fit gets its own label', async () => {
  const plan = await planSubtitles(found(), { codes: ['heb'], check: ok, fit: fitOf({ 'https://w/he-flux': 0.55, 'https://s/he-1': 0.12, 'https://s/en-2': 0.4 }) });
  assert.equal(plan.mode, 'fit');
  assert.equal(plan.aiFirst, false);
  assert.deepEqual(plan.existing, [
    { url: 'https://w/he-flux', fitted: true, label: 'code' },
    { url: 'https://s/he-1', fitted: false, label: 'other' },
  ]);
  assert.deepEqual(plan.sources[0], { url: 'https://s/en-hash', lang: 'eng', ref: null });
  assert.equal(plan.sources[1].ref, 'https://s/en-hash');
});

test('nearly equal fits are decided by the release name', async () => {
  const plan = await planSubtitles(found(), { codes: ['heb'], check: ok, fit: fitOf({ 'https://w/he-flux': 0.62, 'https://s/he-1': 0.64 }) });
  assert.deepEqual(plan.existing.map((s) => s.url), ['https://w/he-flux', 'https://s/he-1']);
});

test('when no Hebrew file fits, the in-sync machine translation is picked first', async () => {
  const plan = await planSubtitles(found(), { codes: ['heb'], check: ok, fit: fitOf({ 'https://w/he-flux': 0.2, 'https://s/he-1': 0.1 }) });
  assert.equal(plan.aiFirst, true);
  assert.equal(plan.sources[0].url, 'https://s/en-hash');
  assert.ok(plan.existing.every((s) => s.label === 'other'));
});

test('a file that could not be checked in time keeps the language code but does not win over a fitting one', async () => {
  const plan = await planSubtitles(found(), { codes: ['heb'], check: ok, fit: fitOf({ 'https://s/he-1': 0.6 }) });
  assert.deepEqual(plan.existing.map((s) => [s.url, s.label]), [
    ['https://s/he-1', 'code'],
    ['https://w/he-flux', 'code'],
  ]);
  assert.equal(plan.aiFirst, false);
});

test('without a file name or hash the old order is kept', async () => {
  const plain = found({ file: readExtra(undefined), available: found().available.map(({ m, ...s }) => s) });
  const plan = await planSubtitles(plain, { codes: ['heb'], check: ok, fit: () => assert.fail('nothing to measure') });
  assert.equal(plan.mode, 'plain');
  assert.deepEqual(plan.existing.map((s) => s.url), ['https://w/he-flux', 'https://s/he-1']);
  assert.ok(plan.existing.every((s) => !s.fitted && s.label === 'code'));
  assert.equal(plan.aiFirst, false);
});

test('when the first source does not fit, the reference itself is translated', async () => {
  const f = found({ sources: [{ url: 'https://s/en-2', lang: 'eng' }] });
  const plan = await planSubtitles(f, { codes: ['heb'], check: ok, fit: fitOf({ 'https://s/en-2': 0.1, 'https://w/he-flux': 0.1, 'https://s/he-1': 0.1 }) });
  assert.deepEqual(plan.sources, [{ url: 'https://s/en-hash', lang: 'eng', ref: null }]);
  assert.equal(plan.aiFirst, true);
  assert.equal(parseRelease(FILE).group, 'flux');
});

test('a source or reference that is gone from the site is skipped', async () => {
  // the hash-matched English file is gone (OpenSubtitles HTTP 469)
  const dead = new Set(['https://s/en-hash']);
  const check = async (url) => !dead.has(url);
  const plan = await planSubtitles(found(), { codes: ['heb'], check, fit: fitOf({ 'https://w/he-flux': 0.1, 'https://s/he-1': 0.1 }) });
  assert.ok(plan.sources.every((s) => s.url !== 'https://s/en-hash'), 'the dead file is not offered');
  assert.equal(plan.sources[0].url, 'https://s/en-2');
  assert.equal(plan.reference, null, 'no other file is known to be timed for this release');
});
