// Two ways to number the same episode.
//
// Catalogues split long anime into seasons (season 2, episode 1), while many
// subtitle uploads number it straight through (episode 13) - and an anime id
// that could not be mapped arrives the other way round, as "season 1, episode
// 25" for a show whose first season has 12. Subtitle sites follow whichever
// numbering the uploader used, so when one finds nothing the other is tried.
//
// Both numberings come from one list: the show's episodes in the catalogue,
// specials (season 0) left out, in order. The running number of an episode is
// its position in that list. That only holds when no episode is missing from
// the list before it, so a season with a gap gives no answer at all: guessing
// would mean another episode's subtitles.

/**
 * @param {Array<{season?:number, episode?:number, number?:number}>} videos Cinemeta's episode list
 * @returns {Array<{season:number, episode:number}>} regular episodes, in order, each once
 */
export function regularEpisodes(videos) {
  const seen = new Set();
  return (videos || [])
    .map((v) => ({ season: v.season, episode: v.episode ?? v.number }))
    .filter((v) => Number.isInteger(v.season) && v.season > 0 && Number.isInteger(v.episode) && v.episode > 0)
    .filter((v) => {
      const key = `${v.season}:${v.episode}`;
      return !seen.has(key) && seen.add(key);
    })
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/** True when every season up to and including `season` runs 1, 2, 3... with no gap. */
function noGapsThrough(episodes, season) {
  const next = new Map(); // season -> the episode number expected next
  for (const { season: s, episode } of episodes) {
    if (s > season) break;
    const expected = next.get(s) ?? 1;
    if (episode !== expected) return false;
    next.set(s, expected + 1);
  }
  // Seasons are numbered 1, 2, 3... too.
  for (let s = 1; s <= season; s++) if (!next.has(s)) return false;
  return true;
}

/** Season/episode -> running number (1-based), or null when it cannot be told for sure. */
export function toRunning(episodes, season, episode) {
  if (!noGapsThrough(episodes, season)) return null;
  const index = episodes.findIndex((e) => e.season === season && e.episode === episode);
  return index < 0 ? null : index + 1;
}

/** Running number -> season/episode, or null when it cannot be told for sure. */
export function fromRunning(episodes, running) {
  const found = episodes[running - 1];
  return found && noGapsThrough(episodes, found.season) ? found : null;
}

/**
 * The same episode under the other numbering, as a video id.
 * @param {{imdbId:string, season:number, episode:number}} wanted
 * @param {Array<object>} videos Cinemeta's episode list for the show
 * @returns {string[]} zero or one id
 */
export function runningAlternatives({ imdbId, season, episode }, videos) {
  const episodes = regularEpisodes(videos);
  if (season > 1) {
    const running = toRunning(episodes, season, episode);
    return running ? [`${imdbId}:1:${running}`] : [];
  }
  if (season === 1 && episode > episodes.filter((e) => e.season === 1).length) {
    const found = fromRunning(episodes, episode);
    return found && found.season > 1 ? [`${imdbId}:${found.season}:${found.episode}`] : [];
  }
  return [];
}
