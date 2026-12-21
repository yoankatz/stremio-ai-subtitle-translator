// A source whose file is gone for good is replaced, never served.

import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseSource } from '../src/sync/chooseSource.js';
import { servingFor } from '../src/sync/serving.js';
import { holdBack } from '../src/sync/holdBack.js';
import { withoutGone } from '../src/sync/goneSource.js';
import { IDENTITY } from '../src/sync/fitTiming.js';

// Irregular gaps, so a file only lines up with itself at one shift.
const starts = Array.from({ length: 120 }, (_, i) => i * 4_000 + ((i * 7919) % 1_700));
const file = (url, extra = {}) => ({ url, lang: 'eng', starts, ...extra });
const gone = (url) => ({ url, lang: 'eng', starts: [], missing: 'gone' });
const forNow = (url) => ({ url, lang: 'eng', starts: [], missing: 'for-now' });

test('chooseSource: a gone source is judged unfit and the next fitting one is chosen', async () => {
  const reference = { kind: 'consensus', members: [file('r1'), file('r2')] };
  const decided = await chooseSource([gone('dead'), file('alive')], reference, ['heb'], []);
  assert.equal(decided.verdicts.get('dead').why, 'gone');
  assert.equal(decided.chosen.url, 'alive');
  assert.equal(servingFor({ reference: 'consensus', ...decided }, { url: 'dead', lang: 'eng' }).source.url, 'alive');
});

test('chooseSource: a file missing only for the moment is still left unjudged', async () => {
  const reference = { kind: 'consensus', members: [file('r1'), file('r2')] };
  const decided = await chooseSource([forNow('busy'), file('alive')], reference, ['heb'], []);
  assert.equal(decided.verdicts.has('busy'), false);
  assert.equal(servingFor({ reference: 'consensus', ...decided }, { url: 'busy', lang: 'eng' }).why, 'unjudged');
});

test('no agreed timing: a gone source is replaced by the first source that downloaded, as it is', () => {
  const { verdicts, chosen } = withoutGone([gone('dead'), forNow('busy'), file('alive')]);
  const plan = { reference: null, chosen, fit: IDENTITY, verdicts };
  assert.deepEqual(servingFor(plan, { url: 'dead', lang: 'eng' }), { source: { url: 'alive', lang: 'eng' }, fit: IDENTITY, why: 'replaced' });
  assert.equal(servingFor(plan, { url: 'busy', lang: 'eng' }).why, 'no-plan');
  // Nothing gone: the plan stays as it was before.
  assert.deepEqual(withoutGone([file('a'), forNow('b')]), { verdicts: new Map(), chosen: null });
});

test('incomplete plan: the gone verdict stands, so the dead source is still replaced', async () => {
  const reference = { kind: 'consensus', members: [file('r1'), file('r2')] };
  const held = holdBack(await chooseSource([gone('dead'), file('alive')], reference, ['heb'], []));
  assert.equal(held.verdicts.get('dead')?.why, 'gone');
  assert.equal(servingFor({ reference: 'consensus', ...held }, { url: 'dead', lang: 'eng' }).source.url, 'alive');
});
