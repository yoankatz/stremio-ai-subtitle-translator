import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { voteShift } from '../src/sync/vote.js';
import { IDENTITY, fitTiming, isIdentity } from '../src/sync/fitTiming.js';
import { findConsensus } from '../src/sync/consensus.js';
import { chooseReference } from '../src/sync/reference.js';
import { chooseSource, judgeCandidate } from '../src/sync/chooseSource.js';
import { describeFit, mapTime, retimeCues, retimeSrt } from '../src/sync/retime.js';
import { servingFor } from '../src/sync/serving.js';
import { holdBack } from '../src/sync/holdBack.js';
import { decodeExtra, encodeExtra } from '../src/sources/sourceRef.js';

const cote = JSON.parse(readFileSync(new URL('./fixtures/timing-cote-s01e01.json', import.meta.url), 'utf8'));
const english = cote.ep1.find((f) => f.lang === 'eng');
const french = cote.ep1.find((f) => f.lang === 'fra');

// --- synthetic timelines ---------------------------------------------------

/** A plausible episode: n line starts, 1-6 s apart, from a seeded generator. */
function episode(n, seed = 1) {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = [];
  let t = 2_000;
  for (let i = 0; i < n; i++) out.push(Math.round((t += 1_000 + rand() * 5_000)));
  return out;
}
const move = (starts, scale, shiftMs) => starts.map((t) => Math.round(t * scale + shiftMs));
const thin = (starts, keepEvery) => starts.filter((_, i) => i % keepEvery !== 0);

// --- the measurement --------------------------------------------------------

test('two copies of one timing agree fully; a shifted copy agrees after the shift', () => {
  const a = episode(300);
  assert.equal(voteShift(a, a).peak, 1);
  const shifted = voteShift(a, move(a, 1, 42_000));
  assert.equal(shifted.shiftMs, 42_000);
  assert.ok(shifted.peak > 0.95);
});

test('the fit finds a speed that is not a standard frame-rate ratio', () => {
  const reference = episode(380, 7);
  // The file to fix: 0.929 speed relative to the reference and 55 s early,
  // with a fifth of its lines split differently.
  const broken = thin(move(reference, 1 / 0.9289, -55_000 / 0.9289), 5);
  const fit = fitTiming(broken, reference);
  assert.ok(Math.abs(fit.scale - 0.9289) < 0.0015, `scale ${fit.scale}`);
  assert.ok(Math.abs(fit.shiftMs - 55_000) < 1_500, `shift ${fit.shiftMs}`);
  assert.ok(fit.peak > 0.7);
});

test('the fit keeps files that already agree as they are', () => {
  const a = episode(300, 3);
  const fit = fitTiming(thin(a, 4), a);
  assert.ok(isIdentity(fit), describeFit(fit));
});

test('unrelated timings do not fit', () => {
  const fit = fitTiming(episode(350, 11), episode(350, 99));
  assert.ok(fit.peak < 0.3, `peak ${fit.peak}`);
});

// --- which timing is the right one -------------------------------------------

test('consensus: the biggest group of agreeing files, copies counting once', () => {
  const base = episode(300, 5);
  const files = [
    { id: 'a', starts: base },
    { id: 'a-copy', starts: base },
    { id: 'b', starts: thin(move(base, 1, 400), 3) },
    { id: 'c', starts: thin(move(base, 1, -700), 4) },
    { id: 'odd', starts: move(base, 1.07, 20_000) },
  ];
  const consensus = findConsensus(files);
  assert.deepEqual(consensus.members.map((f) => f.id).sort(), ['a', 'a-copy', 'b', 'c']);
  assert.equal(consensus.votes, 3); // a and its copy are one vote
});

test('consensus: no clear majority means no consensus', () => {
  const files = [1, 2, 3, 4].map((seed) => ({ id: String(seed), starts: episode(300, seed) }));
  assert.equal(findConsensus(files), null);
});

test('a hash-matched file is the reference, with the files that agree with it', () => {
  const base = episode(300, 8);
  const files = [
    { id: 'h', url: 'h', hash: true, starts: base },
    { id: 'x', url: 'x', hash: false, starts: thin(move(base, 1, 300), 3) },
    { id: 'y', url: 'y', hash: false, starts: episode(300, 9) },
  ];
  const reference = chooseReference(files);
  assert.equal(reference.kind, 'hash');
  assert.deepEqual(reference.members.map((f) => f.id), ['h', 'x']);
});

// --- the real episode: Classroom of the Elite S1E1 ----------------------------

test('real episode: the agreeing files form the reference; the English and French do not belong', () => {
  const reference = chooseReference(cote.ep1);
  assert.equal(reference.kind, 'consensus');
  assert.ok(reference.votes >= 4, `votes ${reference.votes}`);
  const langs = reference.members.map((f) => f.lang);
  assert.ok(!langs.includes('eng') && !langs.includes('fra'), langs.join(','));
});

test('real episode: the English file is moved onto the right timing before translating', async () => {
  const reference = chooseReference(cote.ep1);
  const choice = await chooseSource([english], reference, ['heb']);
  assert.equal(choice.why, 'source-fits');
  assert.ok(Math.abs(choice.fit.scale - 0.929) < 0.002, describeFit(choice.fit));

  // The line the viewer saw at 0:14 lands where the episode says it.
  const at = mapTime(cote.probe.englishStartMs, choice.fit);
  assert.ok(Math.abs(at - cote.probe.expectedMs) < 2_500, `probe line at ${Math.round(at)} ms`);

  // And the file now ends where the episode ends, not 50 s after it.
  const consensusEnd = Math.max(...reference.members.map((f) => f.starts.at(-1)));
  assert.ok(Math.abs(mapTime(english.starts.at(-1), choice.fit) - consensusEnd) < 5_000);
});

test('real episode: the English file does not "fit" the files of another episode (one other episode measured)', async () => {
  const wrongReference = { members: cote.ep2 };
  assert.equal((await judgeCandidate(english, wrongReference)).ok, false);
});

test('real episode: a file of the agreeing group is translated as it is', async () => {
  const reference = chooseReference(cote.ep1);
  const member = reference.members[0];
  const choice = await chooseSource([member, english], reference, ['heb']);
  assert.equal(choice.chosen.url, member.url);
  assert.ok(isIdentity(choice.fit));
});

test('a source that agrees with the group within its own spread is left alone, not nudged', async () => {
  const reference = chooseReference(cote.ep1);
  const member = [...reference.members].sort((a, b) => b.starts.length - a.starts.length)[0];
  const nearby = { url: 'near', lang: 'eng', starts: member.starts.map((t) => t + 1_100) };
  const choice = await chooseSource([nearby], reference, ['heb']);
  assert.equal(choice.why, 'source-fits');
  assert.ok(isIdentity(choice.fit));
});

test('a source with a sibling of its own release is left alone, even when the majority differs', async () => {
  // Like Breaking Bad 1x3: most files share one timing; the English source
  // and an independently made Spanish file share another, 2.5 s earlier.
  const majority = episode(400, 31);
  // Three independent files (none a copy of another: each over 0.3 s apart).
  const files = [
    { id: 'm1', url: 'm1', starts: majority },
    { id: 'm2', url: 'm2', starts: thin(move(majority, 1, 500), 3) },
    { id: 'm3', url: 'm3', starts: thin(move(majority, 1, -500), 4) },
  ];
  const ownRelease = move(majority, 1, -2_500);
  const source = { url: 'src', lang: 'eng', starts: ownRelease };
  // Made independently: same release timing, its own line splits and jitter.
  const jitter = (starts, seed) => {
    let s = seed;
    return starts.map((t) => t + (((s = (s * 16807) % 2147483647) % 3) - 1) * 80);
  };
  const sibling = { url: 'sib', lang: 'spa', starts: [...jitter(thin(ownRelease, 3), 5), ...episode(60, 77)].sort((a, b) => a - b) };
  const reference = chooseReference([...files, source, sibling]);
  const choice = await chooseSource([source], reference, ['heb'], [...files, source, sibling]);
  assert.equal(choice.why, 'source-fits');
  assert.ok(isIdentity(choice.fit), describeFit(choice.fit));
  assert.equal(choice.verdicts.get('src').why, 'own-release');

  // Without the sibling, the same source is moved onto the majority.
  const alone = await chooseSource([source], reference, ['heb'], [...files, source]);
  assert.ok(Math.abs(alone.fit.shiftMs - 2_500) < 600, describeFit(alone.fit));
});

test('when no source fits, a correctly timed file in another language is translated instead', async () => {
  const reference = chooseReference(cote.ep1);
  const unrelated = { url: 'u', lang: 'eng', starts: episode(380, 42) };
  const choice = await chooseSource([unrelated], reference, ['heb']);
  assert.equal(choice.why, 'from-reference');
  assert.ok(reference.members.some((m) => m.url === choice.chosen.url));
  assert.ok(isIdentity(choice.fit));
});

test('a source that could not be downloaded is never replaced by another language', async () => {
  const reference = chooseReference(cote.ep1);
  const notDownloaded = { url: 'gone', lang: 'eng', starts: [] };
  const choice = await chooseSource([notDownloaded], reference, ['heb']);
  assert.equal(choice.why, 'sources-unchecked');
  assert.equal(choice.chosen, null);
  // ...and the download serves it as it always was.
  const plan = { reference: 'consensus', chosen: null, fit: IDENTITY, verdicts: choice.verdicts };
  assert.deepEqual(servingFor(plan, notDownloaded), { source: notDownloaded, fit: IDENTITY, why: 'unjudged' });
});

test('with files missing for the moment, nothing is moved or replaced', async () => {
  const reference = chooseReference(cote.ep1);
  const moved = await chooseSource([english], reference, ['heb']);
  assert.ok(!isIdentity(moved.fit));
  const held = holdBack(moved);
  assert.equal(held.why, 'held-back');
  assert.deepEqual(servingFor({ reference: 'consensus', ...held, incomplete: true }, english), { source: english, fit: IDENTITY, why: 'unjudged' });

  const unrelated = { url: 'u', lang: 'eng', starts: episode(380, 42) };
  const replaced = await chooseSource([unrelated], reference, ['heb']);
  assert.equal(replaced.why, 'from-reference');
  assert.equal(servingFor({ reference: 'consensus', ...holdBack(replaced) }, unrelated).source, unrelated);

  // A choice that already changes nothing stands as it is.
  const member = reference.members[0];
  const asIs = await chooseSource([member], reference, ['heb']);
  assert.equal(holdBack(asIs), asIs);
});

test('a file matched to the played file overrides the sibling rule', async () => {
  const played = episode(400, 51);
  const hashFile = { url: 'h', lang: 'spa', hash: true, starts: played };
  const ownRelease = move(played, 1, -3_000);
  const source = { url: 'src', lang: 'eng', hash: false, starts: ownRelease };
  const sibling = { url: 'sib', lang: 'fre', hash: false, starts: thin(ownRelease, 3) };
  const files = [hashFile, source, sibling];
  const reference = chooseReference(files);
  assert.equal(reference.kind, 'hash');
  const choice = await chooseSource([source], reference, ['heb'], files);
  assert.ok(Math.abs(choice.fit.shiftMs - 3_000) < 300, describeFit(choice.fit));
});

test('a short file (a signs track) is no sibling', async () => {
  const reference = chooseReference(cote.ep1);
  const signs = { url: 'signs', lang: 'eng', starts: english.starts.slice(5, 15) };
  const choice = await chooseSource([english], reference, ['heb'], [...cote.ep1, signs]);
  assert.ok(Math.abs(choice.fit.scale - 0.929) < 0.002, describeFit(choice.fit));
});

test('a film timed for the European frame rate (23.976/25) is found', () => {
  const reference = episode(1700, 23);
  const broken = thin(move(reference, 25 / 23.976, -8_000), 5);
  const fit = fitTiming(broken, reference);
  assert.ok(Math.abs(fit.scale - 23.976 / 25) < 0.0003, `scale ${fit.scale}`);
  assert.ok(fit.peak >= 0.5, `peak ${fit.peak}`);
});

test('a film-length file is checked quickly (sampling), and still found', () => {
  const reference = episode(1700, 21);
  const broken = thin(move(reference, 1 / 0.96, -20_000 / 0.96), 6);
  const startedAt = Date.now();
  const fit = fitTiming(broken, reference);
  const ms = Date.now() - startedAt;
  assert.ok(Math.abs(fit.scale - 0.96) < 0.0015, `scale ${fit.scale}`);
  assert.ok(ms < 1_500, `took ${ms} ms`);
});

// --- moving the file ---------------------------------------------------------

test('retiming changes the timing lines only, renumbers, and drops lines before the start', () => {
  const srt = '1\n00:00:01,000 --> 00:00:02,000\nfirst\n\n2\n00:00:10,000 --> 00:00:12,500\nsecond\nline two\n';
  const out = retimeSrt(srt, { scale: 1, shiftMs: -5_000 });
  assert.equal(out, '1\n00:00:05,000 --> 00:00:07,500\nsecond\nline two\n');
  assert.equal(retimeSrt(srt, IDENTITY), srt);
  const stretched = retimeSrt(srt, { scale: 0.5, shiftMs: 60_000 });
  assert.match(stretched, /^1\n00:01:00,500 --> 00:01:01,000\nfirst/);
});

test('retimed cues keep their text and line up hint files on the new timing', () => {
  const cues = [{ start: '00:00:10,000', end: '00:00:11,000', text: 'x' }];
  assert.deepEqual(retimeCues(cues, { scale: 0.9, shiftMs: 1_000 }), [{ start: '00:00:10,000', end: '00:00:10,900', text: 'x' }]);
});

// --- serving ----------------------------------------------------------------

test('serving: a fitting source is moved, a misfit is replaced, no plan changes nothing', () => {
  const a = { url: 'a', lang: 'eng' };
  const b = { url: 'b', lang: 'tur' };
  const fit = { scale: 0.93, shiftMs: 55_000 };
  const plan = { reference: 'consensus', chosen: b, fit: IDENTITY, verdicts: new Map([['a', { ok: false }]]) };
  assert.deepEqual(servingFor(null, a), { source: a, fit: IDENTITY, why: 'no-plan' });
  assert.deepEqual(servingFor({ reference: null, verdicts: new Map() }, a), { source: a, fit: IDENTITY, why: 'no-plan' });
  assert.equal(servingFor(plan, a).source, b);
  const fitting = { reference: 'consensus', chosen: a, fit, verdicts: new Map([['a', { ok: true, fit }]]) };
  assert.deepEqual(servingFor(fitting, a), { source: a, fit, why: 'fits' });
});

// --- the played file travels in the link ---------------------------------------

test('the played-file description round-trips, and anything that could leave its path segment is refused', () => {
  const extra = 'filename=Some%20Show%20S01E01%20%5B0A1B2C3D%5D.mkv&videoSize=123456789&videoHash=0123456789abcdef';
  assert.equal(decodeExtra(encodeExtra(extra)), extra);
  assert.equal(encodeExtra(undefined), '-');
  assert.equal(decodeExtra('-'), undefined);
  for (const bad of ['a/b', 'filename=..%2F', 'x?y', 'x#y', 'a b']) assert.equal(decodeExtra(encodeExtra(bad)), undefined, bad);
});
