import test from 'node:test';
import assert from 'node:assert/strict';
import { nextEpisodeExtra } from '../src/jobs/pretranslateNext.js';

test('the next episode is looked up under the release the viewer plays', () => {
  const extra = `filename=${encodeURIComponent('Blackadder.S02E05.Beer.1080p.BluRay.EAC3.2.0.1080p.x265-iVy.mkv')}&videoHash=abc&videoSize=1`;
  assert.equal(decodeURIComponent(nextEpisodeExtra(extra, { season: 2, episode: 5 })), 'filename=Blackadder.S02E06.Beer.1080p.BluRay.EAC3.2.0.1080p.x265-iVy.mkv');
  assert.equal(decodeURIComponent(nextEpisodeExtra(`filename=${encodeURIComponent('Show S1E9 720p.mkv')}`, { season: 1, episode: 9 })), 'filename=Show S1E10 720p.mkv');
  assert.equal(nextEpisodeExtra('filename=Movie.2010.mkv', { season: 1, episode: 1 }), '', 'no episode number in the name');
  assert.equal(nextEpisodeExtra('', { season: 1, episode: 1 }), '');
  assert.equal(nextEpisodeExtra(`filename=${encodeURIComponent('Show.S01E10.mkv')}`, { season: 1, episode: 1 }), '', 'E10 is not E1');
});
