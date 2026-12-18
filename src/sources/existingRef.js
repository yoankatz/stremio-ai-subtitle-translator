// Link to an existing target-language subtitle, served through this server
// so its timing can be checked against the played file (routes/existingFile.js).
// Like sourceRef.js, the link carries the file's address and is validated on
// the way back: only hosts the addon lists files from, so the endpoint cannot
// be used to make this server download anything else.

import { languageSourceHosts } from './languageSources.js';

const OPEN_SUBTITLES_HOST = /(^|\.)strem\.io$/;
const LANG = /^[a-z]{2,3}$/;

const allowedHost = (hostname) => OPEN_SUBTITLES_HOST.test(hostname) || languageSourceHosts().includes(hostname);

export const encodeExisting = (url) => Buffer.from(url, 'utf8').toString('base64url');

/** @returns {{url:string, lang:string} | null} */
export function decodeExisting(encoded, lang) {
  try {
    const url = new URL(Buffer.from(String(encoded), 'base64url').toString('utf8'));
    if (url.protocol !== 'https:' || !allowedHost(url.hostname) || !LANG.test(lang)) return null;
    return { url: url.href, lang };
  } catch {
    return null;
  }
}
