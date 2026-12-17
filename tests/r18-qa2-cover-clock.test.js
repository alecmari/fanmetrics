// r18 live QA: the cover's capture clock ran under the provenance table
// because it was absolutely positioned on a fixed-height cover. It must sit in
// normal flow (pushed to the foot by margin-top:auto in a flex column).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../renderer/social/styles/22-explore-rpt.css', import.meta.url), 'utf8');

function rule(sel) {
  const i = css.indexOf(sel + ' {');
  assert.ok(i >= 0, 'rule missing: ' + sel);
  return css.slice(i, css.indexOf('}', i));
}

test('cover clock is in normal flow, never absolutely positioned', () => {
  const r = rule('.rpt-cover .rpt-cover-clock');
  assert.doesNotMatch(r, /position\s*:\s*absolute/);
  assert.doesNotMatch(r, /bottom\s*:/);
  assert.match(r, /margin\s*:\s*auto 0 0/);
});

test('fixed Letter cover is a flex column so the clock drops to the foot', () => {
  assert.match(css, /\n\.rpt-page--cover \{ display:\s*flex;\s*flex-direction:\s*column;/);
  assert.match(rule('.rpt-page--cover > .rpt-cover'), /flex:\s*1 0 auto/);
  // A measured sheet keeps block flow so sheet-pack measures the real height.
  assert.match(rule('.rpt-sheet > .rpt-page--cover > .rpt-cover'), /display:\s*block/);
});
