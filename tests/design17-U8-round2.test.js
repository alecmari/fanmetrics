import test from 'node:test';
import assert from 'node:assert/strict';
import { fillLastRow } from '../renderer/social/screens/today/board.js';
import { shortBreakdownLine } from '../renderer/social/screens/today/widgets/streams.js';

test('U8: a lone last widget spans the free cells of its row', () => {
  const p = { placed: [
    { r: 0, c: 0, w: 2, h: 1 }, { r: 0, c: 2, w: 2, h: 1 }, { r: 1, c: 0, w: 2, h: 1 },
  ] };
  fillLastRow(p, 4);
  assert.equal(p.placed[2].w, 4);
  assert.equal(p.placed[0].w, 2);
});

test('U8: fillLastRow leaves a card alone when another card sits to its right', () => {
  const p = { placed: [{ r: 0, c: 0, w: 1, h: 2 }, { r: 0, c: 2, w: 2, h: 2 }] };
  fillLastRow(p, 4);
  assert.equal(p.placed[0].w, 1);
});

test('U8: the streams breakdown is short and counts what was left out', () => {
  const svc = (label, gain, included = true) => ({ label, gain, included, rounded: false, why: 'x' });
  const line = shortBreakdownLine({ services: [svc('Spotify', 5), svc('Apple Music', 4), svc('YouTube', null, false)] });
  assert.match(line, /Spotify/);
  assert.match(line, /1 not compared/);
  assert.doesNotMatch(line, /last read/);
});
