// Shows whose later seasons are separate titles on subtitle sites.
//
// The catalogue can list a show as one title with several seasons while the
// subtitle sites list each later season under a title of its own. Blackadder
// is one: Cinemeta has "The Black Adder" with four series of six episodes,
// and OpenSubtitles lists series 3 and 4 only under "Blackadder the Third" and
// "Blackadder Goes Forth" (0 files under the main title, 50+ under each;
// 21.12.2026). Then season 3 episode 1 is episode 1 of the separate title.
//
// A wrong title means another show's subtitles, so the mapping must be
// proven, not guessed from a name. Every later season must have exactly one
// title that:
//   - has a name that starts with the show's name ("Blackadder II" after
//     "The Black Adder", an article in front ignored),
//   - has exactly one season,
//   - with the same number of episodes,
//   - first aired in the same year as that season.
// One later season without such a title, or with two, and nothing is mapped.
// Shows split into seasons inside one title (most anime) never get here: their
// later seasons list subtitles under the main title.

/** Seasons by number (specials left out): number -> { episodes, year } */
export function seasonsOf(videos) {
  const seasons = new Map();
  for (const v of videos || []) {
    const episode = v.episode ?? v.number;
    if (!Number.isInteger(v.season) || v.season < 1 || !Number.isInteger(episode) || episode < 1) continue;
    const season = seasons.get(v.season) || { episodes: new Set(), year: null };
    season.episodes.add(episode);
    const year = Number(String(v.released || v.firstAired || '').slice(0, 4)) || null;
    if (year && (!season.year || year < season.year)) season.year = year;
    seasons.set(v.season, season);
  }
  return new Map([...seasons].map(([n, s]) => [n, { episodes: s.episodes.size, year: s.year }]));
}

/** A name for comparing: lower case, letters and digits only, a leading article left out. */
export function nameKey(name) {
  return String(name || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/^\s*(the|a|an)\s+/, '')
    .replace(/[^a-z0-9]/g, '');
}

/** What to search the catalogue for: the name as it is, without its article, and run together. */
export function searchTerms(name) {
  const plain = String(name || '').trim();
  const withoutArticle = plain.replace(/^(the|a|an)\s+/i, '');
  return [...new Set([plain, withoutArticle, withoutArticle.replace(/\s+/g, '')].filter((t) => t.length >= 3))];
}

/** Whether a search result is worth fetching at all. */
export const mightBeLaterSeason = (base, candidate) =>
  candidate.id !== base.id && nameKey(candidate.name).startsWith(nameKey(base.name)) && nameKey(base.name).length >= 3;

/**
 * @param {{id:string, name:string, seasons:Map<number,{episodes:number, year:number|null}>}} base the show as the catalogue lists it
 * @param {Array<{id:string, name:string, seasons:Map<number,{episodes:number, year:number|null}>}>} candidates other titles found by name
 * @returns {Map<number,string>|null} later season -> the title it is listed under, or null when not proven
 */
export function proveSplit(base, candidates) {
  const later = [...base.seasons.keys()].filter((n) => n >= 2);
  if (!later.length) return null;
  const singles = candidates.filter((c) => mightBeLaterSeason(base, c) && c.seasons.size === 1);

  const mapping = new Map();
  for (const n of later) {
    const season = base.seasons.get(n);
    if (!season.year || !season.episodes) return null;
    const matches = singles.filter((c) => {
      const only = [...c.seasons.values()][0];
      return only.episodes === season.episodes && only.year === season.year;
    });
    if (matches.length !== 1) return null;
    mapping.set(n, matches[0].id);
  }
  // Two seasons proven by the same title is no proof for either.
  return new Set(mapping.values()).size === mapping.size ? mapping : null;
}
