import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const nav = readFileSync(new URL('../renderer/social/screens/content/post-nav.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../renderer/social/screens/content/post-page.js', import.meta.url), 'utf8');

test('U11: post position printed once (rail head carries no count)', () => {
  assert.doesNotMatch(nav, /ctnt-pm__railhd"><span>\$\{/);
});
test('U11: Add note appears once (Notes panel only)', () => {
  assert.equal((page.match(/>Add note…</g) || []).length, 1);
});

const css = readFileSync(new URL('../renderer/social/styles/22-content-page.css', import.meta.url), 'utf8');
test('U11 r1: By platform stats own grid tracks (figs/pills are display:contents), stale stamps behind the row ⓘ', () => {
  assert.match(css, /\.ctnt-plat__figs,\s*\.ctnt-plat__pills \{ display: contents; \}/);
  assert.doesNotMatch(page, /class="ctnt-plat__pills"/);
  assert.match(page, /Why some figures are muted/);
});
test('U11 r1: Since head keeps chip + ⓘ together and the controls on one toolbar row', () => {
  const since = readFileSync(new URL('../renderer/social/screens/content/post-since.js', import.meta.url), 'utf8');
  assert.match(since, /ctnt-sec__meta/);
  assert.match(css, /\.ctnt-since__ctl \{[^}]*flex: 1 0 100%/);
  // 1.9 D Content Task 15: the Metric and Range controls are the kit segmented, no hand pills.
  assert.match(since, /segmented\(\{\s*action: 'content-pp-metric'/);
  assert.doesNotMatch(since, /ctnt-seg__b/);
  assert.doesNotMatch(css, /\.ctnt-seg\b/);
});
test('U11 r1: post toolbar band is flush and unfilled; no hardcoded px sizes in the U11 block', () => {
  const blk = css.slice(css.indexOf('1.7 screen anatomy'));
  assert.match(blk, /\.ctnt-pm__head \{[^}]*background: transparent/);
  assert.doesNotMatch(blk, /\b(96|56|72|44|760)px/);
});

// 1.9 D Content Task 16: the comment coverage chips carry the read outcome
// (data-comment-read), and By platform comes before Since in the page.
test('U11 (1.9 D Task 16): coverage chips are the comment-read line; By platform leads the page', () => {
  assert.match(page, /data-comment-read/);
  assert.doesNotMatch(page, /of \$\{fmtCount\(rep\)\} read/, 'no "N of M read" pairing two different reads');
  const body = page.slice(page.indexOf('export function renderPostPage'));
  assert.ok(body.indexOf('_ptab(') < body.indexOf('renderSince('));
  assert.ok(body.indexOf('renderSince(') < body.indexOf('renderEveryCapture('));
});
