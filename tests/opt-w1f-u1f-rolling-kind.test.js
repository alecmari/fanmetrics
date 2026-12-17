'use strict';

// opt-w1f-u1f-rolling-kind.test.js — optimize-16 w1f (2026-09-25).
// kernelKindFor('monthly_listeners') returned null, so a monthly-listener
// gauge whose window was never stored could not be charted through the kernel.
// It maps to the rolling kind WITHOUT a day count: DESIGN-1.6 §10, only a
// stored 28-day label may say 28 days.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const K = () => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-kernel.js'));

test('monthly_listeners → rolling (no day count); the stored windows keep theirs', async () => {
  const k = await K();
  assert.equal(k.kernelKindFor('monthly_listeners'), 'rolling');
  assert.ok(k.KERNEL_KINDS.includes('rolling'));
  assert.equal(k.kernelKindFor('monthly_listeners_28d'), 'rolling:28d');
  assert.equal(k.kernelKindFor('listeners_7d'), 'rolling:7d');
  assert.equal(k.kernelKindFor('nope'), null);
});

test('a rolling series never says "28 days" and is refused as per-interval change', async () => {
  const k = await K();
  // Elias Thorne, Spotify monthly listeners (clone daily_snapshots.monthly_listeners,
  // platform_key 'spotify'; no window stored on these rows).
  const s = {
    id: 'ml', label: 'Elias Thorne', noun: 'monthly listeners', platform: 'spotify', metricKind: k.kernelKindFor('monthly_listeners'),
    points: [
      { t: '2026-08-30', v: 2234 }, { t: '2026-09-06', v: 2258 },
      { t: '2026-09-12', v: 2196 }, { t: '2026-09-20', v: 2558 },
    ],
  };
  const html = k.renderChart(s, { now: '2026-09-25T15:00:00Z' });
  assert.ok(html.includes('<svg'), 'drawn, not refused');
  assert.ok(!/28[ -]day|last 28/.test(html), 'no invented window length');
  assert.match(k.rollingLabel(s, 'Sep 20'), /^unique, rolling window · as of Sep 20$/);
  assert.throws(() => k.intervalsFrom(s), (e) => e.code === 'not-cumulative');
});
