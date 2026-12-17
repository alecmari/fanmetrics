import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const page = fs.readFileSync(new URL('../renderer/social/screens/music/release/page.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../renderer/social/styles/24-vf-release.css', import.meta.url), 'utf8');
test('service cell stays a table-cell with an inline wrapper', () => {
  assert.match(page, /class="rp-svc vf-svc"><span class="vf-svc-in">/);
  assert.ok(!/\.rp-breakdown \.vf-svc \{[^}]*display:\s*flex/.test(css));
});
test('gain bar is its own full-width grid row', () => {
  assert.match(page, /rp-combined__bar/);
  assert.match(css, /\.rp-combined__bar\s*\{[^}]*grid-column:\s*1 \/ -1/);
});
test('lone total info tip rides inline after the unit', () => {
  assert.match(page, /<\/span>\$\{covNeeded \? '' : infoTip\(lifeTip/);
});
test('r2-release: no footnote sentences, hidden caption, short window chip, in-box rings', () => {
  assert.doesNotMatch(page, /vf-foot-line/);
  assert.match(page, /<caption class="pp-vh">/);
  assert.doesNotMatch(page, /a service that does/);
  assert.match(page, /a service that counts/);
  assert.doesNotMatch(page, /not set`\)\}<\/span><\/span>/);
  assert.match(css, /\.sv-logo--stale\s*\{[^}]*outline-offset:\s*-1px/);
});
