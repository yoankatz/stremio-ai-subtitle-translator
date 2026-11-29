import test from 'node:test';
import assert from 'node:assert/strict';
import { runningEpisodeId, withRunningEpisode } from '../src/stremio/runningEpisode.js';

// A long series as Cinemeta lists it: specials in season 0, then seasons of
// different lengths, entries out of order.
const meta = {
  videos: [
    { season: 2, number: 1 },
    { season: 0, number: 1 },
    { season: 1, episode: 1 },
    { season: 1, episode: 2 },
    { season: 1, episode: 3 },
    { season: 2, number: 2 },
    { season: 3, number: 1 },
  ],
};
const load = async () => meta;

test('season/episode becomes the running number, specials not counted', async () => {
  assert.equal(await runningEpisodeId('tt0388629:2:1', load), 'tt0388629:1:4');
  assert.equal(await runningEpisodeId('tt0388629:3:1', load), 'tt0388629:1:6');
  assert.equal(await runningEpisodeId('tt0388629:1:2', load), null, 'season 1 is already numbered straight');
  assert.equal(await runningEpisodeId('tt0388629:9:9', load), null, 'unknown episode');
  assert.equal(await runningEpisodeId('tt0111161', load), null, 'a movie');
  assert.equal(await runningEpisodeId('tt0388629:2:1', async () => { throw new Error('down'); }), null);
});

test('the running number is tried only when the first lookup finds nothing', async () => {
  const asked = [];
  const list = async (q) => (asked.push(q.videoId), q.videoId === 'tt0388629:1:4' ? ['english file'] : []);
  assert.deepEqual(await withRunningEpisode({ type: 'series', videoId: 'tt0388629:2:1', extra: 'filename=x' }, list, load), ['english file']);
  assert.deepEqual(asked, ['tt0388629:2:1', 'tt0388629:1:4']);

  asked.length = 0;
  const found = async (q) => (asked.push(q.videoId), ['file']);
  assert.deepEqual(await withRunningEpisode({ type: 'series', videoId: 'tt0388629:2:1' }, found, load), ['file']);
  assert.deepEqual(asked, ['tt0388629:2:1']);
});
