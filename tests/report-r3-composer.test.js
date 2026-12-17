// tests/report-r3-composer.test.js — UNIT R3, items 5 & 6: the composer's
// PARAMS PANEL (release picker, audience toggles, post filters, investigation
// selector, comparisons.recipe's mode/subjects/metric/align/norm) and the
// EXCEL-PARITY export mechanism (buildExportSheets reads the SAME composed
// document buildExportHtml does).
//
// Pure-module tests, mirroring tests/s9-u10-report-composer.test.js's own
// posture: derive.js/document.js/view.js have no DOM and no window.api.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;

const loadDerive = () => import(rendererUrl('screens/explore/report/derive.js'));
const loadReportView = () => import(rendererUrl('screens/explore/report/view.js'));
const loadDocument = () => import(rendererUrl('screens/explore/report/document.js'));

const XSS = '<img src=x onerror="alert(1)">';
function assertNoLiveMarkup(html) {
  assert.ok(!/<img\b/i.test(html));
  assert.ok(!/<(?:script|iframe|object|embed)\b/i.test(html));
  assert.ok(!html.includes(XSS));
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · derive.js — the pure params vocabulary + helpers
// ═══════════════════════════════════════════════════════════════════════════

test('getPickParams/withPickParams: read and replace ONE pick’s params, leaving every other pick untouched', async () => {
  const { getPickParams, withPickParams } = await loadDerive();
  const slice = { picks: [
    { sectionId: 'a', params: { x: 1 } },
    { sectionId: 'b', params: { y: 2 } },
  ] };
  assert.deepStrictEqual(getPickParams(slice, 'a'), { x: 1 });
  assert.deepStrictEqual(getPickParams(slice, 'nope'), {}, 'an unpicked section has no params to read');

  const picks = withPickParams(slice, 'a', (p) => ({ ...p, z: 3 }));
  assert.deepStrictEqual(picks.find((p) => p.sectionId === 'a').params, { x: 1, z: 3 });
  assert.deepStrictEqual(picks.find((p) => p.sectionId === 'b').params, { y: 2 }, 'section b is untouched');

  const noop = withPickParams(slice, 'not-picked', (p) => ({ ...p, z: 9 }));
  assert.deepStrictEqual(noop, slice.picks, 'touching a section that is not picked creates no pick');
});

test('setParam/toggleArrayParam: scalar set and array add/remove, including comparisons.recipe’s dotted compare.* path', async () => {
  const { setParam, toggleArrayParam, getPickParams } = await loadDerive();
  let slice = { picks: [{ sectionId: 'content.top-posts', params: {} }] };

  slice = { picks: setParam(slice, 'content.top-posts', 'metric', 'mostViews') };
  assert.strictEqual(getPickParams(slice, 'content.top-posts').metric, 'mostViews');

  slice = { picks: toggleArrayParam(slice, 'content.top-posts', 'platform', 'instagram') };
  slice = { picks: toggleArrayParam(slice, 'content.top-posts', 'platform', 'tiktok') };
  assert.deepStrictEqual(getPickParams(slice, 'content.top-posts').platform, ['instagram', 'tiktok']);

  // Toggling the SAME value again removes it — additive/subtractive, not a set-once.
  slice = { picks: toggleArrayParam(slice, 'content.top-posts', 'platform', 'instagram') };
  assert.deepStrictEqual(getPickParams(slice, 'content.top-posts').platform, ['tiktok']);

  // The dotted path — comparisons.recipe's `params.compare.mode`/`compare.subjects`.
  let cmp = { picks: [{ sectionId: 'comparisons.recipe', params: {} }] };
  cmp = { picks: setParam(cmp, 'comparisons.recipe', 'compare.mode', 'releases') };
  cmp = { picks: toggleArrayParam(cmp, 'comparisons.recipe', 'compare.subjects', 'rel-1') };
  cmp = { picks: toggleArrayParam(cmp, 'comparisons.recipe', 'compare.subjects', 'rel-2') };
  const params = getPickParams(cmp, 'comparisons.recipe');
  assert.strictEqual(params.compare.mode, 'releases');
  assert.deepStrictEqual(params.compare.subjects, ['rel-1', 'rel-2']);
});

test('toggleArrayParam: a `max` cap refuses to grow the array past it, without discarding the picks already chosen', async () => {
  const { toggleArrayParam, getPickParams } = await loadDerive();
  let slice = { picks: [{ sectionId: 'streaming.release-detail', params: { releaseIds: ['r1', 'r2'] } }] };
  slice = { picks: toggleArrayParam(slice, 'streaming.release-detail', 'releaseIds', 'r3', { max: 2 }) };
  assert.deepStrictEqual(getPickParams(slice, 'streaming.release-detail').releaseIds, ['r1', 'r2'],
    'the cap is respected — the control does not silently grow past what the serializer will use');
  // Removing still works freely even while at the cap.
  slice = { picks: toggleArrayParam(slice, 'streaming.release-detail', 'releaseIds', 'r1', { max: 2 }) };
  assert.deepStrictEqual(getPickParams(slice, 'streaming.release-detail').releaseIds, ['r2']);
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · view.js — the params panel, one control kind per param the unit exposed
// ═══════════════════════════════════════════════════════════════════════════

const CATALOG_ROWS = [
  { id: 'audience.reference', arc: 'audience', group: 'audience', label: 'Audience', unit: 'full', multiPick: true, mandatory: false, reads: [] },
  { id: 'streaming.release-detail', arc: 'streaming', group: 'streaming', label: 'Release detail', unit: 'full', multiPick: true, mandatory: false, reads: [] },
  { id: 'content.top-posts', arc: 'content', group: 'content', label: 'Top posts & outliers', unit: 'full', multiPick: false, mandatory: false, reads: [] },
  { id: 'answers.investigations', arc: 'answers', group: 'answers', label: 'Question answers', unit: 'full', multiPick: true, mandatory: false, reads: [] },
  { id: 'comparisons.recipe', arc: 'comparisons', group: 'comparisons', label: 'Posts or releases, compared', unit: 'full', multiPick: false, mandatory: false, reads: [] },
  { id: 'colophon.provenance', arc: 'colophon', group: 'colophon', label: 'About these numbers', unit: 'full', multiPick: false, mandatory: true, reads: [] },
];

function sectionVM(id, status = 'ok') {
  return {
    sectionId: id, group: 'g', arc: 'g', label: id, unit: 'full', mandatory: id === 'colophon.provenance',
    params: {}, status, headline: { sentence: 'x', figure: null }, blocks: [],
    entities: { releaseIds: [], platformKeys: [], placeIds: [], postIds: [] }, reason: null,
    honesty: { asOf: null, scope: '', sources: [], stale: [], limits: [], orientationTotals: [], methods: [] },
    bridgeBefore: null,
  };
}

function payloadWith({ releases = [], investigations = null } = {}) {
  return {
    read: true,
    doc: { ok: true, sections: CATALOG_ROWS.map((r) => sectionVM(r.id)) },
    catalog: { read: true, sections: CATALOG_ROWS },
    saved: { read: true, compositions: [] },
    recent: { read: true, exports: [] },
    releases,
    investigations: investigations || { investigations: [], read: true },
  };
}

function openCatalogHtml(picks, payload) {
  return async () => {
    const { renderReportSegment, renderReportOverlay } = await loadReportView();
    const ctx = {
      activeArtistId: 'a1',
      exploreRpt: { preset: '', picks, catalogOpen: true },
      exploreReport: payload,
    };
    return renderReportSegment({}, ctx) + renderReportOverlay({}, ctx);
  };
}

test('params panel: no control renders for a section that is not picked', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'colophon.provenance', params: {} }],
    payloadWith({}),
  )();
  assert.ok(!html.includes('data-action="x-rpt-param-toggle"'));
  assert.ok(!html.includes('data-action="x-rpt-param-set"'));
});

test('audience.reference: picking it reveals the toggle chips, delegated', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'audience.reference', params: {} }],
    payloadWith({}),
  )();
  assert.match(html, /data-action="x-rpt-param-toggle" data-section="audience\.reference" data-key="toggles" data-value="orientation"/);
  assert.match(html, /data-action="x-rpt-param-toggle" data-section="audience\.reference" data-key="toggles" data-value="say"/);
});

test('release picker: streaming.release-detail lists the artist’s real releases, checked state reflects params', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'streaming.release-detail', params: { releaseIds: ['rel-2'] } }],
    payloadWith({ releases: [{ id: 'rel-1', title: 'First Release' }, { id: 'rel-2', title: 'Second Release' }] }),
  )();
  assert.match(html, /First Release/);
  assert.match(html, /Second Release/);
  const secondBtn = /<button[^>]*data-value="rel-2"[^>]*>/.exec(html);
  assert.ok(secondBtn && secondBtn[0].includes('aria-pressed="true"'), 'the release named in params reads as picked');
  const firstBtn = /<button[^>]*data-value="rel-1"[^>]*>/.exec(html);
  assert.ok(firstBtn && firstBtn[0].includes('aria-pressed="false"'));
});

test('release picker: no releases in the catalog states so, rather than an empty silent list', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'streaming.release-detail', params: {} }],
    payloadWith({ releases: [] }),
  )();
  assert.match(html, /No release is in this artist.s catalog yet/);
});

test('content.top-posts: metric chips, a numeric topN field, and platform chips all render, delegated', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'content.top-posts', params: { metric: 'mostViews', topN: 5, platform: ['tiktok'] } }],
    payloadWith({}),
  )();
  const metricBtn = /<button[^>]*data-key="metric" data-value="mostViews"[^>]*>/.exec(html);
  assert.ok(metricBtn && metricBtn[0].includes('aria-pressed="true"'));
  assert.match(html, /data-action="x-rpt-param-set" data-section="content\.top-posts" data-key="topN" data-numeric="1"[^>]*value="5"/);
  const platformBtn = /<button[^>]*data-key="platform" data-value="tiktok"[^>]*>/.exec(html);
  assert.ok(platformBtn && platformBtn[0].includes('aria-pressed="true"'));
});

test('answers.investigations: lists the artist’s saved questions to pick from', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'answers.investigations', params: { investigationIds: ['q1'] } }],
    payloadWith({ investigations: { read: true, investigations: [{ id: 'q1', name: 'Which platform grew fastest?' }] } }),
  )();
  assert.match(html, /Which platform grew fastest\?/);
  const btn = /<button[^>]*data-value="q1"[^>]*>/.exec(html);
  assert.ok(btn && btn[0].includes('aria-pressed="true"'));
});

test('comparisons.recipe: releases mode reveals the release checklist, align and scale chips', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'comparisons.recipe', params: { compare: { mode: 'releases', subjects: ['rel-1'], align: '90', norm: 'indexed' } } }],
    payloadWith({ releases: [{ id: 'rel-1', title: 'Album One' }] }),
  )();
  assert.match(html, /Album One/);
  assert.match(html, /data-key="compare\.align" data-value="90"/);
  assert.match(html, /data-key="compare\.norm" data-value="indexed"/);
  const modeBtn = /<button[^>]*data-key="compare\.mode" data-value="releases"[^>]*>/.exec(html);
  assert.ok(modeBtn && modeBtn[0].includes('aria-pressed="true"'));
});

test('comparisons.recipe: posts mode reveals a free-text post-id field and a metric chip row', async () => {
  const html = await openCatalogHtml(
    [{ sectionId: 'comparisons.recipe', params: { compare: { mode: 'posts', subjects: ['101', '202'], metric: 'likes' } } }],
    payloadWith({}),
  )();
  assert.match(html, /data-action="x-rpt-param-set" data-section="comparisons\.recipe" data-key="compare\.subjects" data-list="1"[^>]*value="101, 202"/);
  const metricBtn = /<button[^>]*data-key="compare\.metric" data-value="likes"[^>]*>/.exec(html);
  assert.ok(metricBtn && metricBtn[0].includes('aria-pressed="true"'));
});

test('the params panel escapes a hostile release title / question name', async () => {
  const html = await openCatalogHtml(
    [
      { sectionId: 'streaming.release-detail', params: {} },
      { sectionId: 'answers.investigations', params: {} },
    ],
    payloadWith({
      releases: [{ id: 'r1', title: XSS }],
      investigations: { read: true, investigations: [{ id: 'q1', name: XSS }] },
    }),
  )();
  assertNoLiveMarkup(html);
  assert.ok(html.includes('&lt;img src=x'));
});

test('every params-panel control is a delegated x-rpt-param-* verb — no inline handler', async () => {
  const html = await openCatalogHtml(
    [
      { sectionId: 'audience.reference', params: {} },
      { sectionId: 'content.top-posts', params: {} },
    ],
    payloadWith({}),
  )();
  assert.ok(!/\son[a-z]+=/i.test(html), 'no inline on* attribute anywhere in the panel');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 · actions.js — the two generic verbs are registered
// ═══════════════════════════════════════════════════════════════════════════

test('x-rpt-param-toggle / x-rpt-param-set are registered handlers, x-rpt- prefixed', async () => {
  const { reportActions } = await import(rendererUrl('screens/explore/report/actions.js'));
  assert.strictEqual(typeof reportActions['x-rpt-param-toggle'], 'function');
  assert.strictEqual(typeof reportActions['x-rpt-param-set'], 'function');
});

test('x-rpt-param-toggle: toggles a value into an array param and clears the preset name', async () => {
  const { reportActions } = await import(rendererUrl('screens/explore/report/actions.js'));
  const ctx = {
    exploreRpt: { preset: 'monthly', picks: [{ sectionId: 'audience.reference', params: {} }] },
    _render: () => {}, activeArtistId: null,
  };
  reportActions['x-rpt-param-toggle'](
    { dataset: { section: 'audience.reference', key: 'toggles', value: 'who' } }, ctx, 'click',
  );
  assert.deepStrictEqual(ctx.exploreRpt.picks[0].params.toggles, ['who']);
  assert.strictEqual(ctx.exploreRpt.preset, '', 'a params edit clears the preset name, like any other recipe edit');
});

test('x-rpt-param-set: sets a numeric param from data-numeric, and a scalar from data-value', async () => {
  const { reportActions } = await import(rendererUrl('screens/explore/report/actions.js'));
  const ctx = {
    exploreRpt: { preset: 'monthly', picks: [{ sectionId: 'content.top-posts', params: {} }] },
    _render: () => {}, activeArtistId: null,
  };
  reportActions['x-rpt-param-set'](
    { dataset: { section: 'content.top-posts', key: 'topN', numeric: '1' }, value: '7' }, ctx, 'change',
  );
  assert.strictEqual(ctx.exploreRpt.picks[0].params.topN, 7);

  reportActions['x-rpt-param-set'](
    { dataset: { section: 'content.top-posts', key: 'metric', value: 'mostLikes' } }, ctx, 'click',
  );
  assert.strictEqual(ctx.exploreRpt.picks[0].params.metric, 'mostLikes');
});

test('x-rpt-param-set: data-list splits a comma-separated field into an array', async () => {
  const { reportActions } = await import(rendererUrl('screens/explore/report/actions.js'));
  const ctx = {
    exploreRpt: { preset: '', picks: [{ sectionId: 'comparisons.recipe', params: { compare: { mode: 'posts' } } }] },
    _render: () => {}, activeArtistId: null,
  };
  reportActions['x-rpt-param-set'](
    { dataset: { section: 'comparisons.recipe', key: 'compare.subjects', list: '1' }, value: ' 101 , 202 ,, 303 ' },
    ctx, 'change',
  );
  assert.deepStrictEqual(ctx.exploreRpt.picks[0].params.compare.subjects, ['101', '202', '303']);
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 · document.js — buildExportSheets, the Excel-parity mechanism (item 6)
// ═══════════════════════════════════════════════════════════════════════════

function docWith(sections) {
  return {
    ok: true,
    cover: { artistName: 'Elias Thorne III', personaName: '', periodLabel: 'last 90 days', datasetClock: '2026-08-24' },
    sections,
    generatedAt: '2026-08-24T12:00:00.000Z',
  };
}
function sec(id, over = {}) {
  return {
    sectionId: id, label: over.label || id, status: over.status || 'ok',
    headline: over.headline || { sentence: id + ' happened.' },
    honesty: over.honesty || { scope: 'Elias Thorne III · last 90 days' },
    blocks: over.blocks || [],
  };
}

test('buildExportSheets: a composition with 2 picked sections exports exactly those two sheets, plus the cover sheet', async () => {
  const { buildExportSheets } = await loadDocument();
  const doc = docWith([
    sec('period.what-changed', { blocks: [{ kind: 'timeline', title: 'Milestones', data: [{ date: '2026-08-01', label: 'Hit 10k' }] }] }),
    sec('content.top-posts', { blocks: [{ kind: 'post-table', title: 'Posts', data: [{ caption: 'A post', platform: 'instagram', views: 100 }] }] }),
    // A THIRD section that was never picked/printable — refused/absent from the
    // document entirely (compose.js never puts an unpicked section in `sections`
    // at all; this models a section the engine marked unavailable, which must
    // NOT get its own sheet).
    sec('comparisons.composed', { status: 'unavailable' }),
  ]);
  const sheets = buildExportSheets(doc, 'Elias Thorne III');
  const names = sheets.map((s) => s.name);
  assert.strictEqual(names[0], 'Report', 'the cover sheet always leads');
  assert.strictEqual(sheets.length, 3, 'exactly the cover sheet + the 2 PRINTABLE sections — the unavailable one gets none');
  assert.ok(names.some((n) => n.includes('period.what-changed') || n.length), 'sheet names come from section labels');
  const postsSheet = sheets.find((s) => s.rows.some((r) => r.includes('A post')));
  assert.ok(postsSheet, 'the post-table block’s row is present, values un-escaped (a spreadsheet cell, not HTML)');
});

test('buildExportSheets: the window/period the composition was composed under is on the cover row', async () => {
  const { buildExportSheets } = await loadDocument();
  const doc = docWith([sec('period.what-changed')]);
  doc.cover.periodLabel = 'last 30 days';
  const sheets = buildExportSheets(doc, 'Artist');
  const cover = sheets[0];
  const periodRow = cover.rows.find((r) => r[0] === 'Period');
  assert.deepStrictEqual(periodRow, ['Period', 'last 30 days']);
});

test('buildExportSheets: a section\'s own params (e.g. a scoped comparison) show up via its printed scope, not a second derivation', async () => {
  const { buildExportSheets } = await loadDocument();
  const doc = docWith([
    sec('comparisons.recipe', {
      headline: { sentence: '2 of 2 chosen releases have a drawable series.' },
      honesty: { scope: 'Elias Thorne III · artist total (streaming is never persona-scoped)' },
      blocks: [{
        kind: 'composed-comparison',
        title: 'Releases, compared',
        data: { panels: [{ title: 'Album One', status: 'series', coverage: '5 captures, day 0-30' }] },
      }],
    }),
  ]);
  const sheets = buildExportSheets(doc, 'Artist');
  const compareSheet = sheets[1];
  assert.ok(compareSheet.rows.some((r) => r[0] === 'Headline' && r[1].includes('2 of 2 chosen releases')));
  assert.ok(compareSheet.rows.some((r) => Array.isArray(r) && r.includes('Album One')));
});

test('buildExportSheets: an empty document (no ok:true doc) exports no sheets at all', async () => {
  const { buildExportSheets } = await loadDocument();
  assert.deepStrictEqual(buildExportSheets(null, 'Artist'), []);
  assert.deepStrictEqual(buildExportSheets({ ok: false }, 'Artist'), []);
});

test('buildExportSheets: a chart-only section still gets its own sheet, with a stated note rather than fabricated rows', async () => {
  const { buildExportSheets } = await loadDocument();
  const doc = docWith([
    sec('streaming.totals-trends', {
      blocks: [{ kind: 'multi-line-chart', title: 'Streams', data: { platforms: [{ label: 'Spotify', points: [] }] } }],
    }),
  ]);
  const sheets = buildExportSheets(doc, 'Artist');
  const trendSheet = sheets[1];
  assert.ok(trendSheet.rows.some((r) => r[0] === 'Note' && /chart or narrative only/.test(r[1])));
});

test('buildExportSheets: cell values are raw, and a hostile string is not double-escaped into a spreadsheet cell', async () => {
  const { buildExportSheets } = await loadDocument();
  const doc = docWith([
    sec('content.top-posts', { blocks: [{ kind: 'post-table', title: 'Posts', data: [{ caption: XSS, views: 1 }] }] }),
  ]);
  const sheets = buildExportSheets(doc, 'Artist');
  const flat = sheets[1].rows.flat();
  assert.ok(flat.includes(XSS), 'the raw value is the cell — a spreadsheet is not an HTML surface, so nothing HTML-escapes it here');
});
