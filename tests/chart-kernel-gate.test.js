'use strict';

// chart-kernel-gate.test.js — THE CHART KERNEL GATE (optimize-16 w0b u10,
// 2026-09-25; AUDIT gap1-13, AUDIT-PLAN theme I "Gate test").
//
//   (a) sparkline([10, null, 12, 13]) never draws the null at the floor and
//       never joins across it (the flipped default).
//   (b) the kernel's x-axis is spaced by DATE: for readings dated 09-01,
//       09-02 and 09-27, x(2) − x(1) ≥ 20 × (x(1) − x(0)).
//   (c) a static scan of screens/** and adapters/**: any file that draws a
//       line (a hand-built `<path d=` / `<polyline`, or a call to one of the
//       legacy drawers) without importing components/chart-kernel.js is a
//       migration site. GATE_MODE 'warn' (waves 0b–2) reports them as
//       diagnostics; wave 3 flips it to 'fail', at which point any such file
//       fails the build and KNOWN_SITES must be empty.
//   (d) a kernel fixture with a null-bearing, source-switching series breaks
//       once per null and once per switch, and the change in the point
//       payload is the same-source change.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const kernel = () => import('file://' + path.join(ROOT, 'components', 'chart-kernel.js'));
const lines = () => import('file://' + path.join(ROOT, 'components', 'chart-lines.js'));

const GATE_MODE = 'warn';

// The files that drew lines without the kernel when the kernel landed
// (2026-09-25). Wave 2 migrates them screen by screen; each migration removes
// its entry. Paths are relative to renderer/social/.
const KNOWN_SITES = Object.freeze([
  'adapters/goals-adapter.js',
  'adapters/music-adapter.js',
  'screens/content/post/adapter.js',
  // 1.9 D Content Task 15: "Since it was posted" strokes one run per stretch
  // of readings (a missing reading breaks it) with its own age axis, which
  // the kernel's date x-axis does not draw yet.
  'screens/content/post-since.js',
  'screens/content/posts.js',
  // 'screens/explore/audience.js' — migrated 2026-09-25 optimize-16 w2a1 (u26):
  // the Audience page draws every line through the kernel.
  'screens/explore/compare/view.js',
  'screens/explore/families/growth.js',
  'screens/explore/families/launch.js',
  'screens/explore/families/lift.js',
  'screens/explore/families/trajectories.js',
  'screens/explore/report/blocks.js',
  // 'screens/meeting/adapter.js' — deleted 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode retired into Present.
  'screens/music/catalog-compact.js',
  'screens/music/catalog/view.js',
  'screens/music/playlists/view.js',
  'screens/music/release-detail.js',
  'screens/music/release/discovery-section.js',
  'screens/music/release/view.js',
  // 'screens/music/war-room-view.js' and 'comparable-overlay-view.js' — deleted 2026-09-30 optimize-16 cleanup (unreachable).
  'screens/roster/trace.js',
  'screens/today/spark-end.js',
  'screens/today/what-changed.js',
  'screens/today/widgets/account-card.js',
  'screens/today/widgets/metric-chart.js',
  'screens/today/widgets/pinned-release.js',
  'screens/today/widgets/streaming-snapshot.js',
]);

// A file "draws a line" when it hand-builds a path or polyline, or calls a
// legacy line primitive.
const DRAWS = [
  /<polyline\b/,
  /<path[^>]*\sd="\$\{/,
  /['"`]M['"`]\s*:\s*['"`]L['"`]/,
  /\?\s*['"`]M['"`]\s*:/,
  /\b(?:sparkline|lineChart|sparkLine|sparkArea|linePath)\(/,
];

function scan() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js')) {
        const src = fs.readFileSync(p, 'utf8');
        if (DRAWS.some((re) => re.test(src)) && !/chart-kernel\.js/.test(src)) {
          out.push(path.relative(ROOT, p).split(path.sep).join('/'));
        }
      }
    }
  };
  walk(path.join(ROOT, 'screens'));
  walk(path.join(ROOT, 'adapters'));
  return out.sort();
}

test('(a) sparkline: a null is never drawn at the floor and never joined across', async () => {
  const { sparkline } = await lines();
  const out = sparkline([10, null, 12, 13], { w: 140, h: 34, name: 'S' });
  assert.ok(out.length > 0);
  // The floor of a 10..13 series is 10; a null coerced to 0 would sit far below it.
  const ys = [...out.matchAll(/(?:M|L)[\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(ys.every((y) => y <= 30.0), 'no coordinate below the plot floor (h − pad = 30)');
  assert.ok(!out.includes('data-cv="0"'), 'no hover target reports a fabricated 0');
  const paths = out.match(/<path d="[^"]*"/g) || [];
  assert.strictEqual(paths.length, 1, 'one stroked run (12 → 13)');
  assert.ok(!/M[^"]*L[^"]*L/.test(paths[0]), 'the stroke does not start at the 10 and cross the null');
  assert.ok(out.includes('class="spark-lone"'), 'the lone 10 before the null is a dot');
});

test('(b) the kernel x-axis is spaced by date', async () => {
  const { xScale, dayNum } = await kernel();
  const d = ['2026-09-01', '2026-09-02', '2026-09-27'].map(dayNum);
  const xs = xScale({ fromDay: d[0], toDay: d[2], x0: 0, x1: 520 });
  const x = d.map((n) => xs.x(n));
  assert.ok(x[2] - x[1] >= 20 * (x[1] - x[0]), `spacing ${x.join(', ')}`);
  // …and so is the legacy sparkline when it is handed its dates.
  const { sparkline } = await lines();
  const out = sparkline([1, 2, 3], { w: 108, h: 30, dates: ['2026-09-01', '2026-09-02', '2026-09-27'] });
  const xsSpark = [...out.matchAll(/(?:M|L)([\d.]+) /g)].map((m) => Number(m[1]));
  assert.ok(xsSpark[2] - xsSpark[1] >= 20 * (xsSpark[1] - xsSpark[0]), `spark spacing ${xsSpark.join(', ')}`);
});

test('(c) gate scan: files that draw lines without the kernel (WARN until wave 3)', (t) => {
  const found = scan();
  const unlisted = found.filter((f) => !KNOWN_SITES.includes(f));
  const migrated = KNOWN_SITES.filter((f) => !found.includes(f));
  for (const f of found) t.diagnostic(`kernel gate (${GATE_MODE}): ${f} draws lines without chart-kernel.js`);
  for (const f of unlisted) t.diagnostic(`kernel gate: NEW site not in KNOWN_SITES: ${f}`);
  for (const f of migrated) t.diagnostic(`kernel gate: ${f} no longer needs its KNOWN_SITES entry (migrated or gone)`);
  if (GATE_MODE === 'fail') {
    assert.deepStrictEqual(found, [], 'every line in screens/** and adapters/** goes through the kernel');
  }
  // The scan itself must keep working: the kernel file is where the gate says.
  assert.ok(fs.existsSync(path.join(ROOT, 'components', 'chart-kernel.js')));
});

test('(d) a null-bearing, source-switching series: one break per null and per switch; same-source change', async () => {
  const K = await kernel();
  const series = {
    id: 'fx', label: '@fixture', noun: 'followers', platform: 'facebook', metricKind: 'level',
    sourceNouns: { og_likes: 'page likes' },
    points: [
      { t: '2026-08-24', v: 13543, source: 'og_likes', exact: 'standin' },
      { t: '2026-08-25', v: 13540, source: 'og_likes', exact: 'standin' },
      { t: '2026-08-28', v: null, source: 'og_likes' },
      { t: '2026-08-31', v: 13532, source: 'og_likes', exact: 'standin' },
      { t: '2026-09-08', v: 13521, source: 'og_likes', exact: 'standin' },
      { t: '2026-09-14', v: 13520, source: 'og_likes', exact: 'standin' },
      { t: '2026-09-21', v: 15845, source: 'exact' },
    ],
  };
  const plan = K.planSeries(series);
  // Runs: [Aug 24, 25] | null | [Aug 31, Sep 8, Sep 14] | switch | [Sep 21]
  assert.deepStrictEqual(plan.runs.map((r) => r.idx.length), [2, 3, 1]);
  assert.strictEqual(plan.switches.length, 1);
  assert.strictEqual(plan.switches[0].fromNoun, 'page likes');
  assert.strictEqual(plan.switches[0].toNoun, 'followers');
  const recs = K.pointRecords(plan, { now: '2026-09-25' });
  const last = recs[recs.length - 1];
  assert.strictEqual(last.change, null, 'no change across the switch (K10)');
  assert.strictEqual(last.changeReason, 'source_changed');
  const sep14 = recs.find((r) => r.iso === '2026-09-14');
  assert.strictEqual(sep14.change.delta, -1, 'same-source change: 13,520 − 13,521');
  const html = K.renderChart(series, { now: '2026-09-25' });
  assert.ok(html.includes('page likes → followers'), 'the switch chip names both measures');
  assert.ok(!/\+2,3\d\d/.test(html), 'the +2,325 instrument change is never printed as growth');
});
