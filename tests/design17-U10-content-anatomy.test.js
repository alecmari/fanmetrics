import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('U10: no loose scope line; clear filters lives in the filter field', () => {
  // 1.9 Plan D Content Task 4: the kit field draws its own Clear.
  const f = read('renderer/social/screens/content/filters.js');
  assert.doesNotMatch(f, /<p class="ctnt-scopeline"/);
  assert.match(f, /filterField\(o\)/);
  assert.match(f, /actionPrefix: 'content-filter'/);
});
test('U10: saved-posts link sits on its own coverage line (1.9 D Content Task 11, M6); strip heading does not repeat the sort', () => {
  const p = read('renderer/social/screens/content/posts.js');
  assert.match(p, /class="ctnt-covline" data-coverage-line/);
  assert.doesNotMatch(p, /class="ctnt-strip__h">Best vs usual/);
});
test('U10: table head prints neither window nor sort again', () => {
  const t = read('renderer/social/screens/content/table.js');
  assert.doesNotMatch(t, /window<i aria-hidden/);
  assert.doesNotMatch(t, /_railFrow\('Sorted by'/);
  assert.doesNotMatch(t, /_railFrow\('Window'/);
});
test('U10 r2: grid head is a panel and does not repeat posts/range; upload count prints once in the table', () => {
  const p = read('renderer/social/screens/content/posts.js');
  assert.doesNotMatch(p, /ctnt-grid__range/);
  const css = read('renderer/social/styles/22-content-posts.css');
  assert.match(css, /\.ctnt-ws--grid \.ctnt-grid \{[^}]*border: 1px solid var\(--rule\)/);
  assert.doesNotMatch(css, /padding: 0 10px; height: 24px/);
  const t = read('renderer/social/screens/content/table.js');
  assert.match(t, /<h2 class="tt">Uploads<\/h2>/);
  assert.match(t, /if \(pages <= 1\) return ''/);
  const v = read('renderer/social/screens/content/view.js');
  assert.match(v, /Click any row to open it here\./);
});
