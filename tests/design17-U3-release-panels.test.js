// design-17 U3: the release page body is panels; each fact prints once; footnotes only when they apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const page = fs.readFileSync(new URL('../renderer/social/screens/music/release/page.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../renderer/social/styles/22-music-release.css', import.meta.url), 'utf8');
test('every body section is a pa-panel, none is a bare rp-sec', () => {
  assert.ok(!/<section class="rp-sec/.test(page));
  assert.ok(!/<section class="rp-answer rp-answer--platforms/.test(page));
  // 1.9 Plan D Releases, Task 8: the gain, per-service and Tracks panels are K16 cards (_kcard).
  assert.ok((page.match(/(?:panel|_kcard)\(\{/g) || []).length >= 7);
});
test('rp-combined has real styles and the breakdown scrolls inside its panel', () => {
  assert.match(css, /\.rp-combined\s*\{/);
  assert.match(css, /\.rp-tw\s*\{[^}]*overflow-x: auto/);
  // 1.9 Plan D Releases, Task 8: the breakdown is the per-service kit table (its region scrolls).
  assert.match(page, /kit\.table\(\{\s*id: 'rp-services'/);
});
test('the plays footnote names only services that count plays', () => {
  assert.ok(!page.includes('Apple Music and SoundCloud count plays'));
  assert.match(page, /playSvcs/);
});
test('no hardcoded colours in the new rules', () => {
  const block = css.slice(css.indexOf('1.7 anatomy'), css.indexOf('.rp-more__toggle'));
  assert.ok(!/#[0-9a-f]{3,6}\b|rgba?\(/i.test(block));
});
test('r1: suggested window is a header chip, not a panel; foot is one line; no duplicate all-time table', () => {
  assert.ok(!/winPanel/.test(page));
  assert.match(page, /rp-window-chip/);
  assert.doesNotMatch(page, /vf-foot-line/, 'r2: honesty notes ride behind the panel ⓘ, no foot sentences');
  assert.match(page, /dropAll/);
  assert.match(page, /const shown = bd\.length \? lanes\.filter\(flagged\) : lanes/);
});
test('r1: the folded Spotify figure survives a chart that cannot be drawn; table lifts into the foot', () => {
  assert.match(page, /_liftChartExtras/);
  assert.match(page, /A chart that cannot be drawn must not take the folded Spotify figure down with it/);
  assert.match(css, /\.rp-col--streams\s*\{/);
});
