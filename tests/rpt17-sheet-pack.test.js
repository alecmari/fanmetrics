'use strict';

// tests/rpt17-sheet-pack.test.js — measured sheets (sheet-pack.js).
//
// Owner 2026-10-12: "make sure it adjusts to be as perfectly formatted as
// possible … look good every time and maximize space". The export is measured
// once and its pages packed in order onto Letter sheets; the preview and the
// PDF draw those same sheets.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'report', rel);

test('packSheets fills each sheet in order and never reorders', async () => {
  const { packSheets } = await import(url('sheet-pack.js'));
  const g = { capacity: 100, gap: 10 };
  const r = packSheets([{ h: 40 }, { h: 40 }, { h: 40 }, { h: 90 }, { h: 5 }], g);
  assert.deepEqual(r.sheets.flat(), [0, 1, 2, 3, 4]);
  assert.deepEqual(r.sheets[0], [0, 1]); // 40 + 10 + 40 = 90 fits
  assert.deepEqual(r.sheets[1], [2]); // 40 + 10 + 90 does not
  assert.deepEqual(r.tall, []);
});

test('packSheets uses the cover gap after a cover', async () => {
  const { packSheets } = await import(url('sheet-pack.js'));
  const items = [{ h: 60, kind: 'cover' }, { h: 35 }];
  assert.deepEqual(packSheets(items, { capacity: 100, gap: 10, coverGap: 4 }).sheets, [[0, 1]]);
  assert.deepEqual(packSheets(items, { capacity: 100, gap: 10, coverGap: 10 }).sheets, [[0], [1]]);
});

test('a page taller than a sheet is marked tall, starts a sheet, and later pages may share its last page', async () => {
  const { packSheets } = await import(url('sheet-pack.js'));
  const r = packSheets([{ h: 30 }, { h: 250 }, { h: 20 }, { h: 90 }], { capacity: 100, gap: 5 });
  assert.deepEqual(r.tall, [1]);
  assert.deepEqual(r.sheets[0], [0]);
  assert.equal(r.sheets[1][0], 1);
  assert.ok(r.sheets[1].includes(2), 'a short page uses the tall page’s last-page room');
  assert.deepEqual(r.sheets.flat(), [0, 1, 2, 3]);
});

test('validSheetPlan accepts only a complete, in-order plan', async () => {
  const { validSheetPlan } = await import(url('document.js'));
  assert.ok(validSheetPlan({ sheets: [[0, 1], [2]], tall: [] }, 3));
  assert.equal(validSheetPlan({ sheets: [[0, 1]], tall: [] }, 3), null, 'missing a page');
  assert.equal(validSheetPlan({ sheets: [[1, 0], [2]] }, 3), null, 'out of order');
  assert.equal(validSheetPlan({ sheets: [[0], [], [1, 2]] }, 3), null, 'empty sheet');
  assert.equal(validSheetPlan([[0, 1, 2]], 3), null, 'bare array is not a plan');
  assert.equal(validSheetPlan(null, 3), null);
  assert.deepEqual(validSheetPlan({ sheets: [[0, 1, 2]], tall: [1, 9] }, 3).tall, [1], 'tall keeps real pages only');
});

test('without a DOM nothing is measured: the preview pages stand alone, the PDF flows', async () => {
  const { measurePreviewPlan, paginateExportHtml, cachedSheetPlan, sheetPlanKey } = await import(url('sheet-pack.js'));
  const key = sheetPlanKey('A@x', { pins: [], orgName: 'Org', preset: 'weekly' });
  assert.equal(await measurePreviewPlan(key, { ok: true, sections: [] }, {}), null);
  assert.equal(cachedSheetPlan(key), null, 'a failed measure is not cached');
  assert.equal(await paginateExportHtml('<html></html>'), null);
  assert.equal(sheetPlanKey(null), null);
});

test('markPageBreaks starts a page before each unit that would overrun, and runs tall units on', async () => {
  const { markPageBreaks } = await import(url('sheet-pack.js'));
  const el = () => { const c = new Set(); return { classList: { add: (x) => c.add(x) }, c }; };
  const u = (start, bottom) => ({ start, bottom, el: el() });
  // Page 100 tall: [0-40] [45-90] fit; [95-150] overruns → break; [155-190] fits after it.
  const a = [u(0, 40), u(45, 90), u(95, 150), u(155, 190)];
  assert.deepEqual(markPageBreaks(a, 100), [2]);
  assert.ok(a[2].el.c.has('rpt-break'));
  assert.ok(!a[3].el.c.has('rpt-break'));
  // A 250-tall unit breaks before itself, is marked tall, and the next page is
  // counted from its estimated tail.
  const b = [u(0, 30), u(35, 285), u(290, 300), u(305, 400)];
  const br = markPageBreaks(b, 100);
  assert.ok(br.includes(1) && b[1].el.c.has('rpt-tall'));
  assert.ok(!b[2].el.c.has('rpt-break'), 'a short unit uses the tall unit’s last page');
  assert.ok(br.includes(3));
});

test('sheetMetrics follows the printed content box (Letter less 0.5in margins)', async () => {
  const { sheetMetrics } = await import(url('sheet-pack.js'));
  const m = sheetMetrics();
  assert.equal(m.width, 720);
  assert.ok(m.capacity > 940 && m.capacity < 960);
  assert.ok(m.gap > m.coverGap);
});

test('renderReportDocument draws the preview plan’s sheets; a bad plan leaves pages alone', async () => {
  const fs = require('fs');
  const Doc = await import(url('document.js'));
  const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/deck17-u5-real-shapes.json'), 'utf8'));
  const d = {
    ok: true,
    cover: { artistName: 'Elias Thorne', preset: 'weekly', windowDays: 7, windowStart: '2026-09-29', windowEnd: '2026-10-05', datasetClock: '2026-10-05', figures: [] },
    atAGlance: null,
    deck: { ok: true, artistName: 'Elias Thorne', slides: JSON.parse(JSON.stringify(REAL.slides)).slice(0, 3) },
    sections: [{ sectionId: 'x', group: 'data', arc: 'data', label: 'X', unit: 'full', status: 'ok', headline: { sentence: 's' }, blocks: [], entities: {}, honesty: { asOf: null, scope: '', sources: [], stale: [], limits: [], orientationTotals: [], methods: [] } }],
  };
  const flow = Doc.renderReportDocument(d, { preset: 'weekly' });
  const total = Number(/data-pages="(\d+)"/.exec(flow)[1]);
  assert.ok(total >= 3);
  assert.ok(!flow.includes('rpt-sheet'), 'no plan → no sheets');
  const idx = Array.from({ length: total }, (_, i) => i);
  const plan = { sheets: [idx.slice(0, 2), idx.slice(2)], tall: [total - 1] };
  const sheeted = Doc.renderReportDocument(d, { preset: 'weekly', sheets: plan });
  assert.equal((sheeted.match(/class="rpt-sheet"/g) || []).length, 2);
  assert.match(sheeted, /data-sheets="2"/);
  assert.match(sheeted, /rpt-sheet-folio[^>]*>1 \/ 2</);
  assert.equal((sheeted.match(/rpt-page--tall/g) || []).length, 1);
  assert.equal((sheeted.match(/class="rpt-page /g) || []).length, total, 'every page still drawn once');
  const ex = Doc.buildExportHtml(d, 'T', { preset: 'weekly' });
  assert.ok(!ex.includes('class="rpt-sheet"'), 'the export is paginated by breaks, not sheets');
  assert.match(ex, /\.rpt-break\{break-before:page/);
  const bad = Doc.renderReportDocument(d, { preset: 'weekly', sheets: { sheets: [[0]], tall: [] } });
  assert.ok(!bad.includes('rpt-sheet'), 'an incomplete plan is ignored');
});
