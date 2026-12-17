// 2026-09-24 optimize-16 fix D — Midnight's backdrop goes near-black, and the
// Connections "Window left" cell stops overflowing into State.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const CSS = fs.readFileSync(new URL('../renderer/social/styles/97-backdrop.css', import.meta.url), 'utf8');

function block(selector) {
  const i = CSS.indexOf(selector + '{');
  assert.ok(i >= 0, 'rule present: ' + selector);
  return CSS.slice(i, CSS.indexOf('}', i));
}

test('Midnight clamps the field toward the near-black ground (Midnight only)', () => {
  // 2026-09-27 optimize-16 w2c: the animated #field is DELETED from
  // 97-backdrop.css (owner decision #57, "the background is completely
  // still"; backdrop.js stopped mounting #field in 1.6). What this test pinned
  // no longer exists; it now pins the retirement: the substrate file carries
  // no field layer, no keyframes and no infinite loop.
  const _bd = CSS
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/@keyframes/.test(_bd), false, 'no keyframes in the substrate');
  assert.equal(/animation\s*:/.test(_bd), false, 'no animation in the substrate');
  assert.equal(/#field|\.(caustics?|blobs?|curtains?|bands|mesh|grain|floor|vignette)\b/.test(_bd), false, 'no retired field layer is styled');
});

test('Midnight does not touch the glass floor or write --floor-a from JS', () => {
  // 2026-09-27 optimize-16 w2c: the animated #field is DELETED from
  // 97-backdrop.css (owner decision #57, "the background is completely
  // still"; backdrop.js stopped mounting #field in 1.6). What this test pinned
  // no longer exists; it now pins the retirement: the substrate file carries
  // no field layer, no keyframes and no infinite loop.
  const _bd = CSS
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/@keyframes/.test(_bd), false, 'no keyframes in the substrate');
  assert.equal(/animation\s*:/.test(_bd), false, 'no animation in the substrate');
  assert.equal(/#field|\.(caustics?|blobs?|curtains?|bands|mesh|grain|floor|vignette)\b/.test(_bd), false, 'no retired field layer is styled');
});

test('Connections: the window cell shows the compact reading with the sentence in its title', async () => {
  const table = await import('../renderer/social/screens/connections/status-table.js');
  const w = table.windowReading({ meter: { state: 'window', left: 25, days: 28, closesOn: 'Oct 12' } });
  assert.equal(w.text, '25 of 28 days left', 'the headline sentence is unchanged');
  assert.equal(w.short, '25/28 days');
  const past = table.windowReading({ meter: { state: 'window', left: -3, days: 28 } });
  assert.equal(past.short, '3d past');
  const src = fs.readFileSync(new URL('../renderer/social/screens/connections/status-table.js', import.meta.url), 'utf8');
  assert.match(src, /nw\(w\.short\)/);
  const css = fs.readFileSync(new URL('../renderer/social/styles/20-connections.css', import.meta.url), 'utf8');
  assert.match(css, /\.cnxb \.cst-wincell \.cst-win \{[^}]*text-overflow: ellipsis/);
});
