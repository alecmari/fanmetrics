// r18 live QA: the release page's weekly label said "+1,324 this week" while
// the headline said the figure covered 8 days, and a column header read
// "Over usually 7 days". Labels must name the real span.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = (p) => import(new URL('../renderer/social/' + p, import.meta.url));

function model(days) {
  const cur = { state: 'week', days, change: 1324, perWeek: (1324 * 7) / days, from: '2026-09-12', to: '2026-09-20', current: true };
  return { ok: true, current: cur, bars: [cur], usual: { ok: true, median: 718 }, fmtOpts: {}, series: { noun: 'streams' } };
}

test('weekly hero says "this week" only for a 7-day span', async () => {
  const { weeklyHeroText } = await load('components/chart-kernel.js');
  assert.match(weeklyHeroText(model(8), { usual: false }), /^\+1,324 in the last 8 days$/);
  assert.match(weeklyHeroText(model(6), { usual: false }), /in the last 6 days$/);
  assert.match(weeklyHeroText(model(7), { usual: false }), /^\+1,324 this week$/);
});

test('release headline: one comparison plus one value, span named', async () => {
  const { momentumHeadline } = await load('screens/music/release/page.js');
  const h = momentumHeadline(model(8));
  assert.match(h.headline, /^Spotify streams are up 61% on a usual week: about 1,159 a week in the 8 days to Sep 20/);
  assert.doesNotMatch(h.headline, /this week|718|1,324/);
});

test('breakdown column header is plain English', () => {
  const src = readFileSync(new URL('../renderer/social/screens/music/release/page.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Over\$\{commonSpan \? ` <span class="rp-rate">usually/);
  // 1.9 Plan D Releases, Task 8: the per-service kit table's header is the plain "Usual span".
  assert.match(src, /label: 'Usual span'/);
});
