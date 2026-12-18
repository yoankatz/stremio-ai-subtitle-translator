// Existing Hebrew subtitles from Wizdom, the largest Israeli subtitle
// collection, through its public Stremio addon (see addonSubtitles.js).

import { config } from '../config.js';
import { listAddonSubtitles } from './addonSubtitles.js';

/**
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 * @returns {Promise<Array<{url:string, lang:'heb', name:string, origin:'wizdom'}>>} empty when Wizdom has nothing
 */
export const listWizdom = (query) => listAddonSubtitles(config.wizdomBase, query, { lang: 'heb', origin: 'wizdom' });
