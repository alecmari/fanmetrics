'use strict';

// optimize-16 · w2b2 · u28 (2026-09-25) — REPORTS (DESIGN-1.6 §5.7).
//
//   the picker mirrors the engine's presets; the page count sits on the
//   selected segment and is paginate()'s own; the Period menu overrides;
//   "One-page summary" is a Weekly toggle; the Release recap entry point
//   (release-window.js rw-recap → applyPreset('release')) still works;
//   the cover: tenant + "Weekly artist report · page 1 of N", refuses a figure
//   without a unit and window, prints "Where these numbers come from" and the
//   footer; the rail: Present, one Share menu with its caption, Pinned from
//   Ask, Sections, Saved reports, Recent exports (existence + temp flags);
//   the export handlers state file facts and open the Reports folder;
//   the two-page spread is a container query.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const { REPORT_PRESETS, PICKER_PRESET_IDS } = require('../electron/v2/report/presets');

let Dv; let Vw; let Doc; let Sh; let Act;
test.before(async () => {
  Dv = await import(url('screens/explore/report/derive.js'));
  Vw = await import(url('screens/explore/report/view.js'));
  Doc = await import(url('screens/explore/report/document.js'));
  Sh = await import(url('screens/explore/report/share.js'));
  Act = await import(url('screens/explore/report/actions.js'));
});

function doc() {
  return {
    ok: true,
    cover: {
      artistName: 'Elias Thorne', windowDays: 7, windowStart: '2026-09-15', windowEnd: '2026-09-21', datasetClock: '2026-09-21', preset: 'weekly',
      brief: { sentence: 'Instagram followers rose +8,851, around the same time as the Sep 15 reel (timing only; readings are a week apart).' },
      figures: [
        { sectionId: 'a', label: 'Catalog momentum', figure: 1881, unit: 'streams gained', basis: 'period', window: { days: 7, start: '2026-09-15', end: '2026-09-21' }, caption: 'streams gained · last 7 days', sourceNote: '' },
        { sectionId: 'b', label: 'No unit', figure: 5, unit: null, basis: 'period', window: { days: 7, start: '2026-09-15', end: '2026-09-21' }, caption: 'things' },
        { sectionId: 'c', label: 'No window', figure: 9, unit: 'posts', basis: 'period', window: null, caption: 'posts' },
      ],
      figureNotes: ['All-time totals are not on this cover. They print in their own sections, labelled all-time.'],
      provenance: [{ label: 'Spotify', throughText: 'Sep 20 (about 1 day behind)', capturedText: 'Sep 21', howText: 'captured by the team on Studio' }],
      footer: 'Fanmetrics · from captures through Sep 21, 2026 · days are Central time',
    },
    atAGlance: null,
    sections: [{ sectionId: 'x', group: 'data', arc: 'data', label: 'X', unit: 'full', status: 'ok', headline: { sentence: 's' }, blocks: [], entities: {}, honesty: { asOf: null, scope: '', sources: [], stale: [], limits: [], orientationTotals: [], methods: [] } }],
  };
}

test('u28 report: the renderer presets mirror the engine (ids, labels, periods, sections)', () => {
  for (const id of PICKER_PRESET_IDS) {
    const e = REPORT_PRESETS.find((p) => p.id === id);
    const r = Dv.presetById(id);
    assert.equal(r.label, e.label, id);
    assert.equal(r.windowDays, e.windowDays, id);
    assert.deepEqual(r.sections.slice(), e.sections.slice(), id);
  }
  assert.deepEqual(Dv.PICKER_PRESET_IDS.slice(), PICKER_PRESET_IDS.slice());
  assert.equal(Dv.DEFAULT_PRESET, 'weekly');
});

test('u28 report: the picker is a 5-segment radiogroup; the count is on the selected one and matches paginate()', () => {
  const ctx = { activeArtistId: 'a1', exploreRpt: { preset: 'weekly', picks: [{ sectionId: 'x', params: {} }], windowDays: 7 }, exploreReport: { read: true, doc: doc(), accountId: 'a1' } };
  const html = Vw.renderReportSegment({}, ctx);
  const segs = [...html.matchAll(/class="xrpt-seg-btn( on)?" role="radio" aria-checked="(true|false)" data-action="x-rpt-preset" data-id="([a-z]+)"/g)];
  assert.deepEqual(segs.map((m) => m[3]), PICKER_PRESET_IDS.slice());
  assert.equal(segs.filter((m) => m[2] === 'true').length, 1);
  // 1.7 U12: the page count prints once, as the paper's own folio — not on the pill.
  assert.equal((html.match(/xrpt-seg-pages/g) || []).length, 0, 'the pill carries no page count');
  assert.match(html, /data-action="x-rpt-period"/);
  assert.match(html, /data-action="x-rpt-summary-toggle" aria-pressed="false">One-page summary</);
  assert.ok(!/xrpt-bar[^>]*data-glass/.test(html), 'no glass on the content plane');
});

test('u28 report: picking a preset applies its period; the Period menu overrides it; the summary is a Weekly toggle', () => {
  const ctx = { exploreRpt: { preset: 'weekly', picks: [], windowDays: 7 }, _render() {}, activeArtistId: null };
  Act.reportActions['x-rpt-preset']({ dataset: { id: 'quarterly' } }, ctx, 'click');
  assert.equal(ctx.exploreRpt.windowDays, 90);
  Act.reportActions['x-rpt-period']({ value: '30' }, ctx, 'change');
  assert.equal(ctx.exploreRpt.windowDays, 30);
  assert.equal(ctx.exploreRpt.preset, 'quarterly', 'a period is not a section edit');
  Act.reportActions['x-rpt-preset']({ dataset: { id: 'release' } }, ctx, 'click');
  assert.equal(ctx.exploreRpt.windowDays, 30, 'Release recap keeps the reader’s period');
  Act.reportActions['x-rpt-preset']({ dataset: { id: 'weekly' } }, ctx, 'click');
  Act.reportActions['x-rpt-summary-toggle'](null, ctx, 'click');
  assert.equal(ctx.exploreRpt.preset, 'summary');
  Act.reportActions['x-rpt-summary-toggle'](null, ctx, 'click');
  assert.equal(ctx.exploreRpt.preset, 'weekly');
});

test('u28 report: the Release recap entry point (release-window rw-recap) still lands on preset "release"', () => {
  const src = read('renderer/social/components/release-window.js');
  assert.match(src, /derive\.applyPreset\(RECAP_PRESET_ID\)/);
  assert.equal(read('renderer/social/adapters/release-window-adapter.js').match(/RECAP_PRESET_ID = '([a-z]+)'/)[1], 'release');
  assert.ok(Dv.applyPreset('release'), 'the id still exists');
});

test('u28 report: the cover — tenant, page 1 of N, period, brief with caveat, figures with unit and window only', () => {
  const html = Doc.renderCover(doc().cover, [], { orgName: 'Green Door Artists', preset: 'weekly', pageCount: 4 });
  assert.match(html, /rpt-cover-org">Green Door Artists</);
  assert.match(html, /rpt-cover-kind">Weekly artist report · page 1 of 4</);
  assert.match(html, /rpt-cover-period">Sep 15–21 \(7 days\)</);
  assert.match(html, /\(timing only; readings are a week apart\)/);
  assert.match(html, /Catalog momentum/);
  assert.ok(!/No unit/.test(html), 'a figure without a unit is refused');
  assert.ok(!/No window/.test(html), 'a figure without a window is refused');
  assert.match(html, /Where these numbers come from/);
  assert.match(html, /<th scope="col" class="rpt-th">Data through<\/th>/);
  assert.match(html, /captured by the team on Studio/);
  assert.match(html, /Fanmetrics · from captures through Sep 21, 2026 · days are Central time/);
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(html), 'no ISO date on the cover');
});

test('u28 report: the rail — Present tinted, ONE Share menu with its caption, Pinned from Ask, Sections, Saved, Recent', () => {
  const ctx = {
    activeArtistId: 'a1',
    exploreRpt: { preset: 'weekly', picks: [{ sectionId: 'x', params: {} }], windowDays: 7, shareOpen: true },
    exploreReport: {
      read: true, doc: doc(), accountId: 'a1',
      investigations: { read: true, investigations: [{ id: 'q1', name: 'Which posts beat their usual?' }] },
      saved: { read: true, compositions: [] },
      recent: { read: true, exports: [
        { id: 'e1', kind: 'report', format: 'pdf', rangeLabel: 'last 7 days', filePath: '/Users/x/Documents/Fanmetrics/Reports/a.pdf', createdAt: '2026-09-22T10:00:00Z', exists: true },
        { id: 'e2', kind: 'report', format: 'pdf', rangeLabel: 'last 90 days', filePath: '/var/folders/13/x/T/elias_thorne_report-1749.pdf', createdAt: '2026-06-08T10:00:00Z' },
        { id: 'e3', kind: 'report', format: 'excel', rangeLabel: 'last 90 days', filePath: '/Users/x/old.xlsx', createdAt: '2026-06-08T10:00:00Z', exists: false },
      ] },
    },
  };
  const html = Vw.renderReportSegment({}, ctx);
  assert.match(html, /class="xrpt-present" data-action="present-enter"/);
  assert.equal((html.match(/data-action="x-rpt-share-toggle"/g) || []).length, 1, 'one Share button');
  assert.match(html, /role="menu"[\s\S]*Export PDF[\s\S]*Export data \(Excel\)[\s\S]*Copy summary as image/);
  assert.ok(!/x-rpt-copy-link/.test(html), 'Copy link (temp path) is retired');
  assert.match(html, /Files go to Documents › Fanmetrics › Reports/);
  assert.match(html, /Pinned from Ask[\s\S]*Which posts beat their usual\?[\s\S]*Becomes: Question answers/);
  assert.match(html, /Sections<\/h2>[\s\S]*data-action="x-rpt-edit-open"/);
  assert.match(html, /In a temporary folder · may be deleted/);
  assert.match(html, /1 file is no longer there\./);
  assert.ok(!/data-action="x-rpt-open-recent" data-id="e3"/.test(html), 'a missing file is not offered to open');
});

test('u28 report: export facts — temporary paths and missing files are flagged from the record', () => {
  assert.deepEqual(Sh.exportFlags({ filePath: '/private/var/folders/ab/T/x.pdf' }), { missing: false, temporary: true });
  assert.deepEqual(Sh.exportFlags({ filePath: '/Users/a/Documents/x.pdf', exists: false }), { missing: true, temporary: false });
  assert.deepEqual(Sh.exportFlags({ filePath: '/Users/a/Documents/x.pdf', exists: true, temporary: false }), { missing: false, temporary: false });
  const lines = Sh.summaryLines(doc(), { orgName: 'Green Door Artists' });
  assert.equal(lines.period, 'Sep 15–21 (7 days)');
  assert.deepEqual(lines.figures.map((f) => f.value), ['1,881'], 'the image carries only figures the cover would print');
});

test('u28 report: the export handlers stat each ledger row and open the Reports folder (no new channel)', () => {
  const src = read('electron/ipc-handlers.js');
  assert.match(src, /exports: loadExportHistory\(clean\)\.exports\.map\(_withExportFileFacts\)/);
  assert.match(src, /function _withExportFileFacts\(row\)[\s\S]*fs\.existsSync\(fp\)[\s\S]*os\.tmpdir\(\)/);
  assert.match(src, /path\.join\(app\.getPath\('documents'\), 'Fanmetrics', 'Reports'\)/);
  assert.match(src, /const folder = data\.kind === 'report' \? _reportsFolder\(\) : null;/);
});

test('u28 report: a two-page spread is a container query on the canvas; sheets are US Letter', () => {
  const c = read('renderer/social/styles/22-explore-rpt.css');
  assert.match(c, /\.xrpt-canvas \{ container-type: inline-size; container-name: rpt-canvas; \}/);
  assert.match(c, /@container rpt-canvas \(min-width: 1500px\) \{[\s\S]*grid-template-columns: repeat\(2, max-content\)/);
  assert.match(c, /\.rpt-page \{ width: min\(215\.9mm, 100%\); min-height: 279\.4mm; \}/);
  assert.match(read('renderer/social/screens/explore/report/view.js'), /class="xcanvas xrpt-canvas"/);
});

test('u28 report: the rail heads and table heads are sentence case (no mono kickers)', () => {
  const c = read('renderer/social/styles/22-explore-rpt.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const head = /\.xrpt-rail-k \{([^}]*)\}/.exec(c)[1];
  assert.ok(!/uppercase|--font-mono/.test(head));
  const th = /\.rpt-th \{([^}]*)\}/.exec(c)[1];
  assert.ok(!/uppercase|--font-mono/.test(th));
});

// 2026-09-27 optimize-16 W2 integration (u28): the page count must be the
// sheet count. Blocks that printed taller than a Letter sheet (a six-service
// chart, the colophon's Methods & limits, a post table with wrapped captions)
// spilled physical pages the picker never counted. Verified in the headless
// harness on the clone: every sheet of Weekly / 30 / 90 days for both artists
// measures 816×1056. These pin the weights that make that hold.
test('u28 report: pagination weights match what prints (charts two-up, lists cut between entries)', async () => {
  const B = await import(url('screens/explore/report/blocks.js'));
  assert.equal(Dv.chartPanelRows(3), 18, 'three panels stack');
  assert.equal(Dv.chartPanelRows(6), 18, 'six panels print two to a row: three rows');
  const six = { kind: 'multi-line-chart', data: { platforms: Array.from({ length: 6 }, (_, i) => ({ platformKey: 'p' + i, points: [{ date: '2026-09-01', value: 1 }, { date: '2026-09-02', value: 2 }] })) } };
  assert.ok(Dv.blockRows(six) <= Dv.FULL_PAGE_BUDGET, 'a six-service chart fits one sheet');
  assert.match(B.renderBlock ? B.renderBlock(six) : B.printLineChart(six.data.platforms.map((p) => ({ label: p.platformKey, points: p.points }))), /rpt-charts--grid/);
  // Methods & limits: 40 long sentences are cut between entries, never inside one.
  const long = 'x'.repeat(200);
  const colo = { sectionId: 'colophon.provenance', status: 'ok', unit: 'full', blocks: [{ kind: 'colophon-methods', title: 'Methods & limits', caption: 'How the figures above were derived.', data: { methods: Array.from({ length: 40 }, () => long), limits: [] } }] };
  const pages = Dv.paginate({ ok: true, cover: {}, sections: [colo] }).filter((p) => p.kind === 'sections');
  assert.ok(pages.length >= 2, 'the list continues on another sheet');
  const methods = pages.flatMap((p) => p.slots.flatMap((s) => s.blocks.flatMap((b) => b.data.methods || [])));
  assert.equal(methods.length, 40, 'every entry prints exactly once');
  for (const p of pages) for (const s of p.slots) for (const b of s.blocks) assert.ok(Dv.blockRows(b) <= Dv.FULL_PAGE_BUDGET);
  assert.deepEqual(Dv.paginationFaults(Dv.paginate({ ok: true, cover: {}, sections: [colo] })), []);
  const caps = pages.flatMap((p) => p.slots.flatMap((s) => s.blocks.map((b) => b.caption))).filter(Boolean);
  assert.equal(caps.length, 1, 'the caption closes the list once');
  // A post row whose caption wraps weighs more than a bare row.
  const short = Dv.blockRows({ kind: 'post-table', data: [{ caption: 'hi' }] });
  const wrapped = Dv.blockRows({ kind: 'post-table', data: [{ caption: 'y'.repeat(240) }] });
  assert.ok(wrapped > short);
});

test('u28 report: the report CSS draws lines unfilled and has no mono uppercase continuation kicker', () => {
  const c = read('renderer/social/styles/22-explore-rpt.css');
  assert.match(c, /\.rpt-line\.rpt-line \{ fill: none;/, 'the series class must not fill a polyline into a polygon');
  const cont = /\.rpt-continued \{[^}]*\}/.exec(c)[0];
  assert.ok(!/uppercase|font-mono/.test(cont));
  const pk = /\.rpt-pair-k \{[^}]*\}/.exec(c)[0];
  assert.ok(!/uppercase|font-mono/.test(pk));
});
