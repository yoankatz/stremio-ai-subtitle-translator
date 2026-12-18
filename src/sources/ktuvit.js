// Existing Hebrew subtitles from Ktuvit, the other large Israeli subtitle
// collection, through its public Stremio addon (see addonSubtitles.js).
// Checked 18.12.2026: UTF-8 files, and the list follows the played file's name.

import { config } from '../config.js';
import { listAddonSubtitles } from './addonSubtitles.js';

/**
 * @param {{type:'movie'|'series', videoId:string, extra?:string}} query
 * @returns {Promise<Array<{url:string, lang:'heb', name:string, origin:'ktuvit'}>>} empty when Ktuvit has nothing
 */
export const listKtuvit = (query) => listAddonSubtitles(config.ktuvitBase, query, { lang: 'heb', origin: 'ktuvit' });
