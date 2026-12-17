'use strict';
// optimize-16 w2a1i (2026-09-25), unit u2a1-integrate — Catalog heat table and
// "Needs attention" direction + materiality (DESIGN-1.6 §4.4, §5.4).
//
// Verifier finding (reverify u24): judge() takes its direction from the SIGN
// of perWeek, and every cumulative rate is positive, so weeks far BELOW usual
// were tinted "above its usual" and reported as "rose". And the plays floor
// was tested against |perWeek|, so Inspiration (Live) at 4–6% above usual was
// "moved more than usual". The fixture is the real clone's Spotify readings for
// the five releases involved (tests/fixtures/opt-w2a1i-catalog-direction.json,
// extracted read-only from the clone through spotify-readings-read-model).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opt-w2a1i-catalog-direction.json'), 'utf8'));
const model = () => import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/music/catalog/report-model.js')).href);

async function report(who) {
  const { buildCatalogReport } = await model();
  return buildCatalogReport({ releases: FX[who].releases, readings: FX[who].readings, today: '2026-09-25', maxIntervals: 12 });
}
function cell(rep, title, from, to) {
  const row = rep.rows.find((r) => r.title === title);
  assert.ok(row, `row ${title}`);
  const iv = row.intervals.find((x) => x.from === from && x.to === to);
  assert.ok(iv, `${title} ${from}→${to}`);
  return iv;
}

test('far-below-usual weeks are classed BELOW, never above (The Daydreamer, Come Around Again, September)', async () => {
  const rep = await report('max');
  const over = cell(rep, 'The Daydreamer', '2026-07-04', '2026-07-11');
  assert.strictEqual(over.perWeek, 244);
  assert.strictEqual(Math.round(over.usual.median), 1135);
  assert.strictEqual(over.cls, 'below');
  const iwyb = cell(rep, 'Come Around Again', '2026-07-04', '2026-07-11');
  assert.strictEqual(iwyb.perWeek, 124);
  assert.strictEqual(Math.round(iwyb.usual.median), 976);
  assert.strictEqual(iwyb.cls, 'below');
  const sep = cell(rep, 'September (feat. Ava Lindqvist)', '2026-07-14', '2026-07-18');
  assert.strictEqual(sep.perWeek, 844);
  assert.strictEqual(Math.round(sep.usual.median), 1308);
  // A 4-day interval is 'short' only under 4 days; this one is judged.
  assert.strictEqual(sep.cls, 'below');
});

test('above-usual weeks still class above (Amber Signal Aug 17 → Aug 23: 784 a week against about 42)', async () => {
  const rep = await report('max');
  const gl = cell(rep, 'Amber Signal', '2026-08-17', '2026-08-23');
  assert.strictEqual(gl.perWeek, 784);
  assert.strictEqual(gl.cls, 'above2');
  const m = rep.moved.find((x) => x.title === 'Amber Signal');
  assert.ok(m, 'Amber Signal is in Moved more than usual');
  assert.strictEqual(m.direction, 'up');
});

test('the moved-run grouping takes its direction from the side of usual: a below-usual run is "down", never "rose"', async () => {
  const { buildCatalogReport, clsSide } = await model();
  assert.strictEqual(clsSide('above1'), 'above');
  assert.strictEqual(clsSide('above2'), 'above');
  assert.strictEqual(clsSide('below'), 'below');
  assert.strictEqual(clsSide('usual'), null);
  // Synthetic: 8 steady weeks at 5,000 a week, then one week at 1,000.
  const days = [];
  const start = Date.UTC(2026, 5, 1);
  for (let i = 0; i <= 10; i += 1) days.push(new Date(start + i * 7 * 86400000).toISOString().slice(0, 10));
  let v = 100000;
  const readings = days.map((d, i) => {
    if (i > 0) v += (i === 10 ? 1000 : 5000 + (i % 2 ? 40 : -40));
    return { releaseId: 't', at: `${d}T12:00:00Z`, streams: v, own7d: null };
  });
  const rep = buildCatalogReport({ releases: [{ id: 't', title: 'Test' }], readings, today: '2026-09-25', maxIntervals: 12 });
  const last = rep.rows[0].intervals[rep.rows[0].intervals.length - 1];
  assert.strictEqual(last.perWeek, 1000);
  assert.strictEqual(last.cls, 'below');
  const m = rep.moved.find((x) => x.title === 'Test');
  assert.ok(m);
  assert.strictEqual(m.direction, 'down');
});

test('materiality applies to the DISTANCE from usual: Inspiration (Live) 526 → 548 a week (≈4–6% above 525) is not moved', async () => {
  const { movedFloor } = await model();
  assert.strictEqual(movedFloor(525), 100, 'max(100/week, 10% of usual)');
  assert.strictEqual(movedFloor(2000), 200);
  const rep = await report('kit');
  const row = rep.rows.find((r) => r.title === 'Inspiration (Live)');
  assert.ok(row);
  for (const iv of row.intervals) {
    assert.ok(iv.cls !== 'above1' && iv.cls !== 'above2', `${iv.from}→${iv.to} (${iv.perWeek}) must not be tinted above`);
  }
  assert.ok(!rep.moved.some((m) => m.title === 'Inspiration (Live)'), 'never "Moved more than usual"');
});

test('the Needs attention sentence never says "rose" for a below-usual week', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/catalog/view.js'), 'utf8');
  assert.match(src, /ran \$\{up \? 'above' : 'below'\} its usual/, 'a step against the previous week names the side of usual');
});
