import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { UnsupportedFile, readEnglishSubtitles } from '../helper/mkv-subs.mjs';
test('an MP4 is "cannot read", not "no English track" (review 05.12.2026)', async () => {
  const server = http.createServer((req, res) => res.end(Buffer.from('\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2', 'binary')));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/file.mp4`;
  await assert.rejects(readEnglishSubtitles(url), UnsupportedFile);
  server.close();
});
