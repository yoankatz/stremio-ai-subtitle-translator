// Reads the English text subtitle track out of an MKV file streamed over HTTP,
// in plain JavaScript - for devices without ffmpeg (Android TV boxes, phones),
// where ffmpeg would not fit in the free storage.
//
// Matroska is a tree of EBML elements (id, size, payload). Only what subtitles
// need is read: the timestamp scale (Info), the track list (Tracks), and the
// blocks of the chosen track inside the clusters. Everything else (video,
// audio, fonts) is skipped as it streams past. The file is read once from
// start to end, the way ffmpeg reads it.

const ID = {
  EBML: 0x1a45dfa3,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TIMECODE_SCALE: 0x2ad7b1,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  TRACK_NUMBER: 0xd7,
  TRACK_TYPE: 0x83,
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  LANGUAGE: 0x22b59c,
  LANGUAGE_BCP47: 0x22b59d,
  NAME: 0x536e,
  FLAG_FORCED: 0x55aa,
  CLUSTER: 0x1f43b675,
  TIMECODE: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
  BLOCK_DURATION: 0x9b,
};
// Containers whose children are read in place (their size may be "unknown").
const TRANSPARENT = new Set([ID.SEGMENT, ID.CLUSTER, ID.BLOCK_GROUP]);
const TEXT_CODECS = new Set(['S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/UTF8', 'S_TEXT/WEBVTT', 'S_ASS', 'S_SSA']);

class EndOfFile extends Error {}

/** A forward-only reader over a fetch() body. */
class StreamReader {
  constructor(body) {
    this.reader = body.getReader();
    this.chunks = [];
    this.length = 0;
    this.pos = 0;
    this.done = false;
  }

  async fill(n) {
    while (this.length < n && !this.done) {
      const { value, done } = await this.reader.read();
      if (done) this.done = true;
      else if (value?.length) {
        this.chunks.push(Buffer.from(value.buffer, value.byteOffset, value.length));
        this.length += value.length;
      }
    }
    return this.length >= n;
  }

  async take(n) {
    if (!(await this.fill(n))) throw new EndOfFile();
    const whole = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const out = whole.subarray(0, n);
    const rest = whole.subarray(n);
    this.chunks = rest.length ? [rest] : [];
    this.length = rest.length;
    this.pos += n;
    return out;
  }

  async skip(n) {
    while (n > 0) {
      if (!this.length && !(await this.fill(1))) throw new EndOfFile();
      const first = this.chunks[0];
      if (first.length <= n) {
        this.chunks.shift();
        this.length -= first.length;
        this.pos += first.length;
        n -= first.length;
      } else {
        this.chunks[0] = first.subarray(n);
        this.length -= n;
        this.pos += n;
        n = 0;
      }
    }
  }

  cancel() {
    this.reader.cancel().catch(() => {});
  }
}

const leadingZeros = (b) => Math.clz32(b) - 24;

async function readId(r) {
  const [first] = await r.take(1);
  const len = leadingZeros(first) + 1;
  if (len > 4) throw new Error('bad element id');
  let id = first;
  if (len > 1) for (const b of await r.take(len - 1)) id = id * 256 + b;
  return id;
}

/** @returns {number} the size, or -1 for "unknown" */
async function readSize(r) {
  const [first] = await r.take(1);
  const len = leadingZeros(first) + 1;
  if (len > 8) throw new Error('bad element size');
  let value = first & (0xff >> len);
  let allOnes = value === 0xff >> len;
  if (len > 1) {
    for (const b of await r.take(len - 1)) {
      value = value * 256 + b;
      if (b !== 0xff) allOnes = false;
    }
  }
  return allOnes ? -1 : value;
}

/** Parses EBML children inside an in-memory buffer. */
function* children(buf) {
  let i = 0;
  while (i < buf.length) {
    const first = buf[i];
    const idLen = leadingZeros(first) + 1;
    if (idLen > 4 || i + idLen > buf.length) return;
    let id = 0;
    for (let k = 0; k < idLen; k++) id = id * 256 + buf[i + k];
    i += idLen;
    const sizeFirst = buf[i];
    const sizeLen = leadingZeros(sizeFirst) + 1;
    if (sizeLen > 8 || i + sizeLen > buf.length) return;
    let size = sizeFirst & (0xff >> sizeLen);
    for (let k = 1; k < sizeLen; k++) size = size * 256 + buf[i + k];
    i += sizeLen;
    yield { id, data: buf.subarray(i, i + size) };
    i += size;
  }
}

const uint = (data) => data.reduce((v, b) => v * 256 + b, 0);
const sint16 = (hi, lo) => ((hi << 8) | lo) << 16 >> 16;

function parseTracks(buf) {
  const tracks = [];
  for (const entry of children(buf)) {
    if (entry.id !== ID.TRACK_ENTRY) continue;
    const t = { number: 0, type: 0, codec: '', language: 'eng', bcp47: '', name: '', forced: false, codecPrivate: '' };
    for (const f of children(entry.data)) {
      if (f.id === ID.TRACK_NUMBER) t.number = uint(f.data);
      else if (f.id === ID.TRACK_TYPE) t.type = uint(f.data);
      else if (f.id === ID.CODEC_ID) t.codec = f.data.toString('latin1').replace(/\0+$/, '');
      else if (f.id === ID.LANGUAGE) t.language = f.data.toString('latin1').replace(/\0+$/, '');
      else if (f.id === ID.LANGUAGE_BCP47) t.bcp47 = f.data.toString('latin1').replace(/\0+$/, '');
      else if (f.id === ID.NAME) t.name = f.data.toString('utf8');
      else if (f.id === ID.FLAG_FORCED) t.forced = uint(f.data) === 1;
      else if (f.id === ID.CODEC_PRIVATE) t.codecPrivate = f.data.toString('utf8');
    }
    tracks.push(t);
  }
  return tracks;
}

/** The English text track: a full one before signs/songs/forced ones. */
/** Not a Matroska file (an MP4, say): this reader cannot tell whether it has an English track. */
export class UnsupportedFile extends Error {}

export function chooseEnglish(tracks) {
  const english = tracks.filter(
    (t) => t.type === 17 && TEXT_CODECS.has(t.codec) && (/^(en|eng)$/i.test(t.language) || /^en\b/i.test(t.bcp47) || /english/i.test(t.name)),
  );
  const full = english.filter((t) => !t.forced && !/sign|song|forced|commentary/i.test(t.name));
  return full[0] || english[0] || null;
}

const pad = (n, w) => String(n).padStart(w, '0');
const assTime = (ms) => `${Math.floor(ms / 3_600_000)}:${pad(Math.floor((ms % 3_600_000) / 60_000), 2)}:${pad(Math.floor((ms % 60_000) / 1000), 2)}.${pad(Math.floor((ms % 1000) / 10), 2)}`;
const srtTime = (ms) =>
  `${pad(Math.floor(ms / 3_600_000), 2)}:${pad(Math.floor((ms % 3_600_000) / 60_000), 2)}:${pad(Math.floor((ms % 60_000) / 1000), 2)},${pad(ms % 1000, 3)}`;

/**
 * @param {string} url the file on a Stremio streaming server
 * @param {{timeoutMs?:number, untilMs?:number, signal?:AbortSignal, paceRate?:number,
 *   stepMs?:number[], onStep?:(found:{kind:'ass'|'srt', text:string, track:object})=>void}} [options]
 *   untilMs: stop at the first cluster that starts after this time (only the opening
 *   minutes are read; 0 = the whole file). signal: stop on demand. paceRate: read at
 *   that many times the pace of playback (0 = as fast as the stream comes; a read
 *   nobody waits for goes paced, a few chunks at a time). onStep: what was read so
 *   far, each time the read passes one of stepMs.
 * @returns {Promise<{kind:'ass'|'srt', text:string, track:object} | null>} null when the file has no English text track
 */
export async function readEnglishSubtitles(url, { timeoutMs = 10 * 60 * 1000, untilMs = 0, signal = null, paceRate = 0, stepMs = [], onStep = null } = {}) {
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
  const res = await fetch(url, { signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0] });
  const started = Date.now();
  const steps = [...stepMs].sort((a, b) => a - b);
  if (!res.ok || !res.body) throw new Error(`file HTTP ${res.status}`);
  const r = new StreamReader(res.body);
  let scale = 1_000_000; // ns per timestamp unit
  let track = null;
  let tracksSeen = false;
  let clusterTime = 0;
  let group = null; // { end, block, duration }
  const events = []; // { start, end, payload }

  const keep = (block, durationUnits) => {
    if (!block) return;
    const start = Math.round(((clusterTime + block.rel) * scale) / 1e6);
    const end = durationUnits ? start + Math.round((durationUnits * scale) / 1e6) : null;
    events.push({ start, end, payload: block.payload });
  };
  const closeGroup = () => {
    if (group) keep(group.block, group.duration);
    group = null;
  };

  try {
    // Not Matroska (an MP4, say): nothing to read, do not download it.
    if (!(await r.fill(4))) throw new UnsupportedFile('empty file');
    const magic = await r.take(4);
    if (magic.readUInt32BE(0) !== ID.EBML) throw new UnsupportedFile('not a Matroska file'); // MP4, AVI...: ffmpeg reads them
    await r.skip(await readSize(r));

    for (;;) {
      if (group && r.pos >= group.end) closeGroup();
      let id;
      try {
        id = await readId(r);
      } catch (error) {
        if (error instanceof EndOfFile) break;
        throw error;
      }
      const size = await readSize(r);
      if (id === ID.BLOCK_GROUP) {
        closeGroup();
        group = { end: size < 0 ? Infinity : r.pos + size, block: null, duration: 0 };
        continue;
      }
      if (TRANSPARENT.has(id)) continue;
      if (id === ID.TIMECODE_SCALE) {
        scale = uint(await r.take(size));
      } else if (id === ID.INFO) {
        continue; // its children (TimecodeScale) are read in place
      } else if (id === ID.TRACKS) {
        track = chooseEnglish(parseTracks(await r.take(size)));
        tracksSeen = true;
        if (!track) return null; // nothing to read: stop downloading
      } else if (id === ID.TIMECODE) {
        closeGroup();
        clusterTime = uint(await r.take(size));
        const clusterMs = (clusterTime * scale) / 1e6;
        // Enough of the opening read: stop downloading the rest of the file.
        if (untilMs && clusterMs > untilMs) break;
        // What was read so far, at each step of the opening.
        if (onStep && track) {
          let passed = false;
          while (steps.length && clusterMs >= steps[0]) {
            steps.shift();
            passed = true;
          }
          if (passed) onStep(format(events, track));
        }
        // A paced read waits until playback would have reached this chunk.
        if (paceRate > 0) {
          const due = started + clusterMs / paceRate - Date.now();
          if (due > 0) await new Promise((resolve) => setTimeout(resolve, due));
          if (signal?.aborted) throw new Error('stopped');
        }
      } else if (id === ID.SIMPLE_BLOCK || id === ID.BLOCK) {
        if (!track) {
          await r.skip(size);
          continue;
        }
        const head = await r.take(Math.min(size, 4));
        // Track number is a VINT (almost always one byte for subtitles).
        const numLen = leadingZeros(head[0]) + 1;
        const number = numLen === 1 ? head[0] & 0x7f : -1;
        if (number !== track.number || numLen !== 1 || size < 4) {
          await r.skip(size - head.length);
          continue;
        }
        const rel = sint16(head[1], head[2]);
        const lacing = (head[3] >> 1) & 3;
        const payload = await r.take(size - 4);
        if (lacing) continue; // laced subtitle frames do not occur in practice
        const block = { rel, payload: payload.toString('utf8') };
        if (id === ID.BLOCK && group) group.block = block;
        else keep(block, 0);
      } else if (id === ID.BLOCK_DURATION && group) {
        group.duration = uint(await r.take(size));
      } else if (size < 0) {
        throw new Error('unknown-size element that is not a container');
      } else {
        await r.skip(size);
      }
    }
  } finally {
    r.cancel();
  }
  closeGroup();
  if (!tracksSeen || !track) return null;
  return format(events, track);
}

/** The events read so far as an SRT or ASS text (a copy: reading may go on). */
function format(source, track) {
  const events = source.map((e) => ({ ...e })).sort((a, b) => a.start - b.start);
  events.forEach((e, i) => {
    if (e.end === null) e.end = Math.min(e.start + 4000, events[i + 1]?.start ?? e.start + 4000);
  });

  if (/ASS|SSA/.test(track.codec)) {
    // Block payload: ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
    const header = track.codecPrivate.includes('[Events]') ? track.codecPrivate.trim() : `${track.codecPrivate.trim()}\n\n[Events]`;
    const format = /^Format:/im.test(header.slice(header.indexOf('[Events]'))) ? '' : '\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';
    const lines = events.map((e) => {
      const fields = e.payload.split(',');
      const rest = fields.slice(1).join(','); // drop ReadOrder
      const [layer, ...tail] = rest.split(',');
      return `Dialogue: ${layer},${assTime(e.start)},${assTime(e.end)},${tail.join(',')}`;
    });
    return { kind: 'ass', text: `${header}${format}\n${lines.join('\n')}\n`, track };
  }
  const srt = events
    .filter((e) => e.payload.trim())
    .map((e, i) => `${i + 1}\n${srtTime(e.start)} --> ${srtTime(e.end)}\n${e.payload.trim().replace(/\r\n?/g, '\n')}\n`)
    .join('\n');
  return { kind: 'srt', text: srt, track };
}
