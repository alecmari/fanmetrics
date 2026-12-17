import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = (f) => fs.readFileSync(path.join(ROOT, 'renderer/social/styles', f), 'utf8');

test('U9: shown handle wraps at word boundaries, never truncated', () => {
  const c = css('23-calendar.css');
  assert.match(c, /\.wa-lab b\.is-handle \{[^}]*overflow-wrap: break-word;[^}]*word-break: keep-all;/);
  assert.doesNotMatch(c, /\.wa-lab b\.is-handle \{[^}]*ellipsis/);
});
test('U9: header band has no card fill; range figures carry no divider', () => {
  const c = css('23-calendar.css');
  const band = c.match(/\.cal-band \{[^}]*\}/)[0];
  assert.doesNotMatch(band, /background|border|box-shadow/);
  assert.doesNotMatch(c.match(/\.cal-figs \{[^}]*\}/)[0], /border-left/);
  assert.equal((c.match(/^\.cal-dots \{/gm) || []).length, 1);
});
test('U9: files refuse line stretches edge to edge', () => {
  assert.match(css('23-files.css'), /\.fl-refuse \{[^}]*justify-self: stretch;/);
  assert.doesNotMatch(css('23-files.css'), /\.fl-kicker/);
});
