// Keeps only the spoken lines of an ASS/SSA subtitle track and writes them
// as SRT. Fan and anime releases carry thousands of extra lines - songs,
// karaoke, signs, typesetting redrawn frame by frame - that must not be
// translated or used for timing (One Piece "One Pace" file, 29.11.2026:
// 7,287 lines, 387 of them dialogue).

const SIGN_STYLE = /sign|song|kara|title|typeset|\bts\b|note|lyric|romaji|insert|eyecatch|\bop\b|\bed\b|opening|ending|logo|screen/i;
const DIALOGUE_STYLE = /default|main|dialog|italic|flashback|thought|narrat|overlap|\btop\b|\balt\b|speech/i;

const assTime = (t) => {
  const m = /^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(String(t || '').trim());
  return m ? ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4].padEnd(3, '0')) : null;
};
const srtTime = (ms) => {
  const p = (n, w) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3_600_000), 2)}:${p(Math.floor((ms % 3_600_000) / 60_000), 2)}:${p(Math.floor((ms % 60_000) / 1000), 2)},${p(ms % 1000, 3)}`;
};

/** Only the spoken lines of an ASS track, as SRT. */
export function assDialogueToSrt(ass) {
  const lines = ass.replace(/\r/g, '').split('\n');
  const events = lines.slice(lines.findIndex((l) => /^\[Events\]/i.test(l.trim())) + 1);
  const formatLine = events.find((l) => /^Format:/i.test(l));
  const format = (formatLine ? formatLine.slice(formatLine.indexOf(':') + 1) : 'Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text')
    .split(',')
    .map((f) => f.trim().toLowerCase());
  const at = (name) => format.indexOf(name);
  const cues = [];
  for (const line of lines) {
    if (!/^Dialogue:/i.test(line)) continue;
    const fields = line.slice(line.indexOf(':') + 1).split(',');
    const text = fields.slice(at('text')).join(',');
    const style = (fields[at('style')] || '').trim();
    const effect = at('effect') >= 0 ? (fields[at('effect')] || '').trim() : '';
    if (/\\p[1-9]/.test(text)) continue; // vector drawing
    if (SIGN_STYLE.test(style) && !DIALOGUE_STYLE.test(style)) continue;
    if (/\\(move|clip|iclip|org|t)\(/.test(text)) continue; // animated typesetting
    if (/\\pos\(/.test(text) && !DIALOGUE_STYLE.test(style)) continue; // a placed sign
    if (/karaoke|banner|scroll/i.test(effect)) continue;
    const plain = text
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' ')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n');
    const start = assTime(fields[at('start')]);
    const end = assTime(fields[at('end')]);
    if (!plain || start === null || end === null || end <= start) continue;
    cues.push({ start, end, text: plain });
  }
  cues.sort((a, b) => a.start - b.start);
  const out = [];
  for (const cue of cues) {
    const prev = out[out.length - 1];
    // The same words again right away: a sign redrawn frame by frame.
    if (prev && prev.text === cue.text && cue.start <= prev.end + 50) {
      prev.end = Math.max(prev.end, cue.end);
      continue;
    }
    out.push({ ...cue });
  }
  return out.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
}
