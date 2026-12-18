// Subtitle files are text in whatever encoding the uploader's editor used.
// Most are UTF-8 today, but older Hebrew, Arabic and Cyrillic files are often
// in the Windows code page of their language. Read as UTF-8 those turn into
// unreadable symbols - and once this server passes a file on (a moved Hebrew
// file is served from here, not from the site), the player shows exactly that.
//
// So: UTF-8 when the bytes are valid UTF-8, otherwise the code page of the
// file's language.

const LEGACY_BY_LANGUAGE = {
  heb: 'windows-1255',
  ara: 'windows-1256',
  per: 'windows-1256',
  fas: 'windows-1256',
  rus: 'windows-1251',
  ukr: 'windows-1251',
  bul: 'windows-1251',
  srp: 'windows-1251',
  mac: 'windows-1251',
  ell: 'windows-1253',
  gre: 'windows-1253',
  tur: 'windows-1254',
  pol: 'windows-1250',
  cze: 'windows-1250',
  ces: 'windows-1250',
  slo: 'windows-1250',
  slk: 'windows-1250',
  hun: 'windows-1250',
  rum: 'windows-1250',
  ron: 'windows-1250',
  hrv: 'windows-1250',
  scc: 'windows-1250',
  slv: 'windows-1250',
};
const WESTERN = 'windows-1252';

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/** The Windows code page files in this language were usually saved in. */
export const legacyEncodingFor = (lang) => LEGACY_BY_LANGUAGE[lang] || WESTERN;

/**
 * @param {Uint8Array} bytes the file as downloaded
 * @param {string} [lang] the file's language code, when known
 * @returns {string} the text (a UTF-8 byte-order mark is dropped)
 */
export function decodeSubtitleBytes(bytes, lang) {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return new TextDecoder(legacyEncodingFor(lang)).decode(bytes);
  }
}
