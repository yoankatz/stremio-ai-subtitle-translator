import test from 'node:test';
import assert from 'node:assert/strict';
import { runningEpisodeId, splitSeasonId, withRunningEpisode } from '../src/stremio/runningEpisode.js';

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

test('a later season filed on the sites as its own title is found by name and year', async () => {
  const blackadder = {
    name: 'The Black Adder',
    releaseInfo: '1983–2009',
    videos: [1, 2, 3, 4].flatMap((season) => [1, 2, 3, 4, 5, 6].map((episode) => ({ season, episode }))).concat([{ season: 0, episode: 1 }]),
  };
  const titles = [
    { id: 'tt0088484', name: 'Blackadder II', releaseInfo: '1986' },
    { id: 'tt0096548', name: 'Blackadder Goes Forth', releaseInfo: '1989' },
    { id: 'tt0092324', name: 'Blackadder the Third', releaseInfo: '1987' },
    { id: 'tt0084988', name: 'The Black Adder', releaseInfo: '1983' },
    { id: 'tt6926440', name: "Blackadder's History", releaseInfo: '2017' },
  ];
  const ofSeason = (n, year) => [1, 2, 3, 4, 5, 6].map((episode) => ({ season: n, episode, released: `${year}-06-01T00:00:00.000Z` }));
  blackadder.videos = [...ofSeason(1, 1983), ...ofSeason(2, 1986), ...ofSeason(3, 1987), ...ofSeason(4, 1989), { season: 0, episode: 1 }];
  const own = { tt0088484: 1986, tt0092324: 1987, tt0096548: 1989 };
  const load = async (_, id) => (id in own ? { videos: ofSeason(1, own[id]) } : blackadder);
  const search = async () => titles;
  assert.equal(await splitSeasonId('tt0084988:2:5', load, search), 'tt0088484:1:5');
  assert.equal(await splitSeasonId('tt0084988:3:1', load, search), 'tt0092324:1:1');
  assert.equal(await splitSeasonId('tt0084988:4:6', load, search), 'tt0096548:1:6');
  assert.equal(await splitSeasonId('tt0084988:1:3', load, search), null, 'season 1 is the title itself');
  assert.equal(await splitSeasonId('tt0084988:2:5', load, async () => titles.slice(0, 1)), null, 'titles do not match the seasons');
  assert.equal(await splitSeasonId('tt0084988:2:5', load, async () => { throw new Error('down'); }), null);

  // Tried only after the season/episode and the running number found nothing.
  const asked = [];
  const list = async (q) => (asked.push(q.videoId), q.videoId === 'tt0088484:1:5' ? ['english file'] : []);
  assert.deepEqual(await withRunningEpisode({ type: 'series', videoId: 'tt0084988:2:5' }, list, load, search), ['english file']);
  assert.deepEqual(asked, ['tt0084988:2:5', 'tt0084988:1:11', 'tt0088484:1:5']);
});

test('a remake with a similar name is not taken for a later season (review 05.12.2026)', async () => {
  // The Office (2001, two seasons) and The Office (2005, nine seasons).
  const uk = { name: 'The Office', releaseInfo: '2001–2003', videos: [
    ...[1, 2, 3, 4, 5, 6].map((episode) => ({ season: 1, episode, released: '2001-07-09T00:00:00.000Z' })),
    ...[1, 2, 3, 4, 5, 6].map((episode) => ({ season: 2, episode, released: '2002-09-30T00:00:00.000Z' })),
  ] };
  const us = { videos: Array.from({ length: 9 }, (_, s) => [1, 2, 3].map((episode) => ({ season: s + 1, episode }))).flat() };
  const load = async (_, id) => (id === 'tt0386676' ? us : uk);
  const search = async () => [{ id: 'tt0386676', name: 'The Office', releaseInfo: '2005–2013' }, { id: 'tt0290978', name: 'The Office', releaseInfo: '2001–2003' }];
  assert.equal(await splitSeasonId('tt0290978:2:1', load, search), null);
});
