import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../renderer/social/styles/24-anat-aud-a.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../renderer/social/screens/explore/audience/over-time.js', import.meta.url), 'utf8');

test('U5 over time: figure never shares a nowrap row with the pill (no clipped numbers)', () => {
  assert.match(css, /\.aud-panel__val \{[^}]*flex-direction: column/);
  assert.match(css, /\.aud-panel__fig \.pp-num--row \{[^}]*flex: none/);
  assert.ok(!/\.aud-panel__fig \{[^}]*min-width: 0/.test(css));
});

test('U5 over time: every tile footer is one line, caveats behind an info tip', () => {
  assert.match(js, /panelFootHtml/);
  assert.match(js, /infoTip\(notes/);
});

test('U5 css: no hardcoded px line sizes', () => {
  assert.ok(!/min-height: 24px|flex: 1 1 280px|line-height: 1\.45|120ms/.test(css));
});
