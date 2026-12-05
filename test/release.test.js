import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRelease, readExtra, releaseScore, strongMatch } from '../src/sources/release.js';
import { rankExisting, pickExisting } from '../src/sources/existingTranslations.js';
import { pickSources } from '../src/sources/pickSources.js';

const FLUX = 'The.Grand.Tour.S05E03.The.Grand.Tour.Sand.Job.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX.mkv';

test('a release name is read into group, source, service, resolution', () => {
  const r = parseRelease(FLUX);
  assert.equal(r.group, 'flux');
  assert.equal(r.source, 'web');
  assert.equal(r.service, 'amzn');
  assert.equal(r.resolution, '1080p');
  assert.deepEqual(r.editions, []);
  assert.equal(parseRelease('[WIZDOM]Inception.2010.1080p.BluRay.x264-REFiNED').group, 'refined');
  assert.equal(parseRelease('[WIZDOM]Inception.2010.1080p.BluRay.x264-REFiNED').source, 'bluray');
  assert.equal(parseRelease('Inception 2010 DVDRip XviD AC3 - LTRG').group, 'ltrg');
  assert.equal(parseRelease('Inception.2010.TS.V2.XviD-PrisM').source, 'cam');
  assert.deepEqual(parseRelease('Movie.2010.EXTENDED.1080p.BluRay.x264-GRP').editions, ['extended']);
});

test('the same group scores above another group, another source and another cut', () => {
  const video = parseRelease('Inception.2010.1080p.BluRay.x264-REFiNED.mkv');
  const same = releaseScore(video, parseRelease('Inception.2010.1080p.BluRay.x264-REFiNED'));
  const otherGroup = releaseScore(video, parseRelease('Inception.2010.720p.BluRay.x264-CtrlHD'));
  const web = releaseScore(video, parseRelease('Inception.2010.1080p.WEB-DL.H264-NTG'));
  const cam = releaseScore(video, parseRelease('Inception.2010.TS.XviD-PrisM'));
  const extended = releaseScore(video, parseRelease('Inception.2010.EXTENDED.1080p.BluRay.x264-REFiNED'));
  assert.ok(same > otherGroup, 'same group first');
  assert.ok(otherGroup > web, 'same source beats another source');
  assert.ok(web > cam, 'a camera copy is the worst');
  assert.ok(same > extended, 'another cut is penalised even with the same group');
  assert.ok(strongMatch(video, parseRelease('Inception.2010.1080p.BluRay.x264-REFiNED')));
  assert.ok(!strongMatch(video, parseRelease('Inception.2010.EXTENDED.1080p.BluRay.x264-REFiNED')));
  assert.ok(!strongMatch(video, parseRelease('Inception.2010.1080p.BluRay.x264-CtrlHD')));
});

test("Stremio's extra segment is read, and its absence is harmless", () => {
  const extra = `filename=${encodeURIComponent(FLUX)}&videoHash=0123abcd&videoSize=987654`;
  const info = readExtra(extra);
  assert.equal(info.filename, FLUX);
  assert.equal(info.videoHash, '0123abcd');
  assert.equal(info.videoSize, '987654');
  assert.equal(info.release.group, 'flux');
  assert.deepEqual(readExtra(undefined), { filename: '', videoHash: '', videoSize: '', release: null });
});

test('existing files are ranked by hash match, then by how well the release fits', () => {
  const open = [
    { url: 'https://s/he-crab', lang: 'heb', movieReleaseName: 'The.Grand.Tour.S05E03.1080p.WEB.H264-SuccessfulCrab' },
    { url: 'https://s/en', lang: 'eng', movieReleaseName: 'whatever' },
  ];
  const extra = [
    { url: 'https://w/ntb', lang: 'heb', name: 'The.Grand.Tour.S05E03.720p.WEB.H264-NTb' },
    { url: 'https://w/flux', lang: 'heb', name: 'The.Grand.Tour.S05E03.Sand.Job.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX' },
  ];
  const release = parseRelease(FLUX);
  assert.deepEqual(rankExisting(open, extra, { codes: ['heb'], release }).map((s) => s.url), ['https://w/flux', 'https://s/he-crab', 'https://w/ntb']);
  assert.deepEqual(pickExisting(open, extra, { max: 1, codes: ['heb'], release }), [{ url: 'https://w/flux' }]);
  // a hash match beats any name
  const hashed = [{ ...open[0], m: 'h' }, open[1]];
  assert.equal(rankExisting(hashed, extra, { codes: ['heb'], release })[0].url, 'https://s/he-crab');
});

test('translation sources follow the hash, then the release that fits the file', () => {
  const subs = [
    { url: 'https://subs5.strem.io/a', lang: 'eng', movieReleaseName: 'Show.S01E01.720p.HDTV.x264-KILLERS' },
    { url: 'https://subs5.strem.io/b', lang: 'eng', movieReleaseName: 'Show.S01E01.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX' },
  ];
  const release = parseRelease('Show.S01E01.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX.mkv');
  assert.deepEqual(pickSources(subs, 2, ['heb'], release).map((s) => s.url), ['https://subs5.strem.io/b', 'https://subs5.strem.io/a']);
  // without a file name the listing order is kept, as before
  assert.deepEqual(pickSources(subs, 2, ['heb']).map((s) => s.url), ['https://subs5.strem.io/a', 'https://subs5.strem.io/b']);
});
