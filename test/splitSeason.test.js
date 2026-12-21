// Later seasons listed as titles of their own: mapped only on proof.

import test from 'node:test';
import assert from 'node:assert/strict';
import { nameKey, proveSplit, searchTerms, seasonsOf } from '../src/stremio/splitSeason.js';
import { splitSeasonId } from '../src/stremio/splitSeasonLookup.js';

const episodes = (season, count, year) =>
  Array.from({ length: count }, (_, i) => ({ season, episode: i + 1, released: `${year}-0${(i % 9) + 1}-01T00:00:00.000Z` }));
const title = (id, name, ...seasons) => ({ id, name, seasons: seasonsOf(seasons.flat()) });

const base = title('tt1000001', 'The Example Show', episodes(1, 6, 1983), episodes(2, 6, 1986), episodes(3, 6, 1987), episodes(0, 2, 1990));
const second = title('tt1000002', 'Example Show II', episodes(1, 6, 1986));
const third = title('tt1000003', 'Example Show the Third', episodes(1, 6, 1987));

test('seasons: specials left out, episodes counted once, first year kept', () => {
  const seasons = seasonsOf([...episodes(1, 3, 2001), { season: 1, episode: 2, released: '2001-01-01' }, ...episodes(0, 4, 2009)]);
  assert.deepEqual([...seasons], [[1, { episodes: 3, year: 2001 }]]);
});

test('names: an article in front and punctuation do not count; search terms', () => {
  assert.ok(nameKey('Example Show II').startsWith(nameKey('The Example Show')));
  assert.deepEqual(searchTerms('The Black Adder'), ['The Black Adder', 'Black Adder', 'BlackAdder']);
});

test('proven: every later season has exactly one title with one season, same episodes, same year', () => {
  assert.deepEqual([...proveSplit(base, [third, second])], [[2, 'tt1000002'], [3, 'tt1000003']]);
});

test('not proven: a later season without a title', () => {
  assert.equal(proveSplit(base, [second]), null);
});

test('not proven: another episode count, another year, two seasons, or another name', () => {
  const wrongCount = title('tt1000004', 'Example Show the Third', episodes(1, 7, 1987));
  const wrongYear = title('tt1000005', 'Example Show the Third', episodes(1, 6, 1988));
  const twoSeasons = title('tt1000006', 'Example Show the Third', episodes(1, 6, 1987), episodes(2, 6, 1988));
  const otherName = title('tt1000007', 'Another Show', episodes(1, 6, 1987));
  for (const bad of [wrongCount, wrongYear, twoSeasons, otherName]) assert.equal(proveSplit(base, [second, bad]), null);
});

test('not proven: two titles fit one season', () => {
  const twin = title('tt1000008', 'Example Show: Third Time', episodes(1, 6, 1987));
  assert.equal(proveSplit(base, [second, third, twin]), null);
});

test('not proven: a show with one season, or one whose later seasons sit in the same title', () => {
  assert.equal(proveSplit(title('tt1', 'Solo', episodes(1, 6, 2000)), [second]), null);
  const anime = title('tt2', 'Example Show', episodes(1, 12, 2016), episodes(2, 12, 2018));
  const movie = title('tt3', 'Example Show the Movie', episodes(1, 1, 2018));
  assert.equal(proveSplit(anime, [movie]), null);
});

test('lookup: asks the catalogue, maps season 3 episode 4 to episode 4 of the third title', async () => {
  const metas = { tt1000001: base, tt1000002: second, tt1000003: third };
  const asJson = (body) => new Response(JSON.stringify(body), { status: 200 });
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/catalog/')) return asJson({ metas: Object.values(metas).map((m) => ({ imdb_id: m.id, name: m.name })) });
    const id = /meta\/series\/(tt\d+)\.json/.exec(u)?.[1];
    const t = metas[id];
    const videos = [...t.seasons].flatMap(([n, s]) => episodes(n, s.episodes, s.year));
    return asJson({ meta: { name: t.name, videos } });
  };
  try {
    assert.equal(await splitSeasonId({ kind: 'imdb', imdbId: 'tt1000001', season: 3, episode: 4 }), 'tt1000003:1:4');
    assert.equal(await splitSeasonId({ kind: 'imdb', imdbId: 'tt1000001', season: 1, episode: 4 }), null);
  } finally {
    globalThis.fetch = original;
  }
});
