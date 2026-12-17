'use strict';

// 1.6 B6 #26 + B7 (2026-09-30):
//   1 · the release page's same-age rank (electron/v2/read-models/release-same-age.js),
//       on a VACUUM INTO copy of the frozen clone fixture, including <3 comparables;
//   2 · the release page draws the SHARED weekly-change bars (chart-kernel
//       weeklyChange + renderWeeklyBars), gaps marked, never a filled zero;
//   3 · pinned Ask answers print in the report ("Pinned to this week's report")
//       in the document model and the print/PDF HTML;
//   4 · the Present deck's weekly numbers ARE the report's (one source).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b6b7-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const SA = require('../electron/v2/read-models/release-same-age');

process.on('exit', () => {
  try { require('../electron/v2/db/index').closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const SEPTEMBER = '5ce9af19-eb95-4ba3-80e0-887391e9671d';
const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;
const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));

let _n = 0;
function copyFixture() {
  _n += 1;
  const dest = path.join(TEST_BASE, `fx-${_n}.sqlite`);
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  return dest;
}

// ── 1 · same-age rank ───────────────────────────────────────────────────────

test('same-age rank: September ranks against every other release at its own week 19 (Spotify only)', { skip }, () => {
  const db = new DatabaseSync(copyFixture());
  try {
    const r = SA.sameAgeRank(db, MAX, SEPTEMBER);
    assert.equal(r.ok, true);
    assert.equal(r.platform, 'spotify');
    assert.equal(r.week, 19, 'newest COMPLETE week of life at the newest Spotify reading (day 135)');
    assert.equal(r.fromDay, 126);
    assert.equal(r.toDay, 133);
    assert.ok(r.comparables >= SA.MIN_COMPARABLES);
    assert.equal(r.of, r.comparables + 1);
    // Recompute the rank independently from the raw rows on the copy.
    const rows = db.prepare(`SELECT p.release_id AS id, r.release_date AS d, p.platform_key, p.captured_at, p.streams
      FROM release_metric_points p JOIN releases r ON r.id = p.release_id
      WHERE r.account_id = ? AND p.platform_key = 'spotify' AND p.streams IS NOT NULL AND r.release_date IS NOT NULL
      ORDER BY p.release_id, p.captured_at`).all(MAX);
    const by = new Map();
    for (const x of rows) { if (!by.has(x.id)) by.set(x.id, { d: x.d, rows: [] }); by.get(x.id).rows.push(x); }
    const gains = new Map();
    for (const [id, v] of by) { const g = SA.weekGain(SA.alignedSpotify(v.rows, v.d), 19); if (g) gains.set(id, g.gain); }
    assert.ok(gains.has(SEPTEMBER));
    assert.equal(gains.size, r.of);
    const mine = gains.get(SEPTEMBER);
    const better = [...gains.entries()].filter(([id, g]) => id !== SEPTEMBER && g > mine).length;
    assert.equal(r.rank, better + 1);
    assert.equal(r.gain, Math.round(mine));
    // Pinned on the frozen fixture.
    assert.deepEqual([r.rank, r.of, r.ordinal], [3, 10, '3rd']);
  } finally { db.close(); }
});

test('same-age rank: fewer than 3 comparables prints NO rank (never a fake "1st of 2")', { skip }, () => {
  const db = new DatabaseSync(copyFixture());
  try {
    const first = SA.sameAgeRank(db, MAX, SEPTEMBER);
    assert.equal(first.ok, true);
    // Keep exactly two comparables: drop every other release's Spotify points.
    const ids = db.prepare(`SELECT DISTINCT r.id FROM releases r JOIN release_metric_points p ON p.release_id = r.id
      WHERE r.account_id = ? AND p.platform_key = 'spotify' AND r.id <> ?`).all(MAX, SEPTEMBER).map((x) => x.id);
    let kept = 0;
    for (const id of ids) {
      const v = db.prepare(`SELECT r.release_date AS d FROM releases r WHERE r.id = ?`).get(id);
      const rows = db.prepare(`SELECT platform_key, captured_at, streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify' AND streams IS NOT NULL ORDER BY captured_at`).all(id);
      const g = SA.weekGain(SA.alignedSpotify(rows, v.d), first.week);
      if (g && kept < 2) { kept += 1; continue; }
      db.prepare(`DELETE FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify'`).run(id);
    }
    assert.equal(kept, 2);
    const r = SA.sameAgeRank(db, MAX, SEPTEMBER);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'too_few');
    assert.equal(r.comparables, 2);
  } finally { db.close(); }
});

test('same-age rank: a missing reading is no value (never 0); a gap wider than 21 days is not bridged', () => {
  const pts = [{ day: 0, value: 0 }, { day: 7, value: 100 }, { day: 40, value: 900 }];
  assert.deepEqual(SA.weekGain(pts, 1), { gain: 100, approx: false });
  assert.equal(SA.weekGain(pts, 3), null, 'day 14 and 21 sit inside a 33-day gap');
  const interp = SA.weekGain([{ day: 0, value: 0 }, { day: 10, value: 100 }, { day: 20, value: 200 }], 1);
  assert.equal(interp.approx, true);
  assert.ok(Math.abs(interp.gain - 70) < 1e-9);
});

// ── 2 · the release page ────────────────────────────────────────────────────

function pageVm(overrides = {}) {
  const dates = []; const pts = [];
  const t0 = Date.parse('2026-06-28T00:00:00Z');
  for (let i = 0; i < 12; i += 1) {
    if (i === 5 || i === 6) continue; // a two-week hole: no reading
    dates.push(new Date(t0 + i * 7 * 86400000).toISOString().slice(0, 10));
    pts.push(12000 + 880 * i);
  }
  return {
    id: 'rel-sept', title: 'September', releaseType: 'Single', releaseDate: '2026-05-08T00:00:00Z',
    placements: [],
    sparkChart: { hasData: true, dates, series: [{ platformKey: 'spotify', points: pts, measured: pts.map(() => true) }] },
    lanesWeekly: {
      perPlatform: [{ platform: 'spotify', from: dates[dates.length - 2], to: dates[dates.length - 1], abs: 880, current: pts[pts.length - 1], prior: pts[pts.length - 2] }],
      notCaptured: [], joined: [], basisChanged: [], unconfirmed: [],
    },
    lanesTable: [{ platformKey: 'spotify', total: pts[pts.length - 1], basisChange: null }],
    sameAge: { ok: true, platform: 'spotify', metric: 'streams', week: 19, fromDay: 126, toDay: 133, rank: 3, of: 10, comparables: 9, gain: 674, approx: true, median: 137, ordinal: '3rd' },
    ...overrides,
  };
}
const pageCtx = { activeArtistId: 'artist-mel', artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-09-27', releases: [], report: null } };

test('release page: the per-week chart is the shared weekly-change bars, the hole is not a filled bar', async () => {
  const { renderReleasePage, releaseWeeklyModel } = await R('screens/music/release/page.js');
  const html = renderReleasePage(pageVm(), pageCtx);
  assert.match(html, /data-kind="release-weekly-bars"/);
  assert.match(html, /data-kind="weekly-bars"/, 'chart-kernel renderWeeklyBars, the bars Today and Audience draw');
  assert.ok(!/rp-spotify-week/.test(html), 'the old interval-bars chart is gone');
  const vm = pageVm();
  const pts = vm.sparkChart.dates.map((d, i) => ({ date: d, value: vm.sparkChart.series[0].points[i] }));
  const m = releaseWeeklyModel(pts, { title: 'September' });
  assert.ok(m && m.ok && m.bars.length >= 2);
  assert.ok(m.bars.some((b) => b.state !== 'week'), 'the two-week hole is a normalised/gap bar, never a +0 week');
});

test('release page: the same-age line prints under the answer; no rank → no line', async () => {
  const { renderReleasePage } = await R('screens/music/release/page.js');
  const { sameAgeLine } = await R('screens/music/release/page-model.js');
  const html = renderReleasePage(pageVm(), pageCtx);
  assert.match(html, /3rd best of 10 releases at 19 weeks old \(Spotify streams\)/);
  assert.match(html, /class="fk-tip"/, 'the method sits behind the ⓘ');
  assert.ok(html.indexOf('rp-rank') > html.indexOf('rp-lead'), 'under "this week"');
  assert.ok(!/rp-rank/.test(renderReleasePage(pageVm({ sameAge: null }), pageCtx)));
  assert.equal(sameAgeLine({ ok: false, reason: 'too_few', comparables: 2 }), null);
  assert.equal(sameAgeLine({ ok: true, rank: 1, of: 3, week: 6, comparables: 2 }), null, '3 comparables are required');
  assert.equal(sameAgeLine({ ok: true, rank: 1, of: 4, week: 6, comparables: 3, ordinal: '1st' }).text, 'Best of 4 releases at 6 weeks old (Spotify streams)');
});

// ── 3 · pinned Ask answers in the report ────────────────────────────────────

function reportDoc() {
  return {
    ok: true,
    cover: { artistName: 'Elias Thorne', windowDays: 7, windowStart: '2026-09-21', windowEnd: '2026-09-27', datasetClock: '2026-09-27' },
    sections: [
      { sectionId: 'streaming.totals-trends', group: 'streaming', label: 'Totals', status: 'empty', reason: { why: 'Nothing.' }, unit: 'half' },
      { sectionId: 'colophon.methods', group: 'colophon', label: 'Methods', status: 'empty', reason: { why: 'None.' }, mandatory: true, unit: 'half' },
    ],
  };
}
const PINS = [
  { id: 'ap-1', accountId: MAX, family: 'growth', params: {}, q: 'Which <song> grew fastest?', sentence: 'Paper Lanterns grew fastest: +1,324 streams on Spotify in 7 days.', fig: '1324', unit: 'streams', asOf: '2026-09-20', pinnedAt: '2026-09-24T10:00:00Z' },
  { id: 'ap-0', accountId: MAX, family: 'lift', params: {}, q: 'Old question', sentence: 'An older answer.', fig: null, unit: '', asOf: '2026-09-01', pinnedAt: '2026-09-02T10:00:00Z' },
];

test('report: a pinned answer joins that week’s document, before the colophon, and prints in the PDF HTML', async () => {
  const { withPinnedAnswers, PINNED_SECTION_ID } = await R('screens/explore/report/pinned.js');
  const { buildExportHtml, renderReportDocument } = await R('screens/explore/report/document.js');
  const doc = withPinnedAnswers(reportDoc(), PINS);
  const ids = doc.sections.map((s) => s.sectionId);
  assert.deepEqual(ids, ['streaming.totals-trends', PINNED_SECTION_ID, 'colophon.methods']);
  const sec = doc.sections[1];
  assert.equal(sec.label, 'Pinned to this week’s report');
  assert.equal(sec.blocks.length, 1, 'a pin from before the week stays out');
  assert.equal(sec.blocks[0].data.answer.sentence, PINS[0].sentence);
  const html = buildExportHtml(doc, 'Elias Thorne');
  assert.match(html, /Pinned to this week’s report/);
  assert.match(html, /Paper Lanterns grew fastest: \+1,324 streams on Spotify in 7 days\./);
  assert.match(html, /Which &lt;song&gt; grew fastest\?/, 'the question is escaped');
  assert.match(html, /Pinned Sep 24/);
  assert.ok(!/x-rpt-remove" data-id="ask\.pinned/.test(renderReportDocument(doc, { editable: true })), 'not a removable pick');
  // Nothing pinned → the same document back.
  const plain = reportDoc();
  assert.equal(withPinnedAnswers(plain, []), plain);
});

// ── 4 · Present deck = report ───────────────────────────────────────────────

test('Present: the deck’s weekly numbers equal the report cover’s for the same week', { skip }, () => {
  const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
  const { composeReport } = require('../electron/v2/report/compose');
  const { REPORT_PRESETS } = require('../electron/v2/report/presets');
  closeDatabase();
  bootstrap(copyFixture());
  const weekly = REPORT_PRESETS.find((p) => p.id === 'weekly');
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-27T18:00:00.000Z') });
  let doc;
  try {
    doc = composeReport({ accountId: MAX, sections: weekly.sections.map((sectionId) => ({ sectionId, params: {} })), window: { days: 7 }, preset: 'weekly' });
  } finally { mock.timers.reset(); }
  assert.ok(doc && doc.ok && doc.deck && doc.deck.ok);
  const week = doc.deck.slides.find((s) => s.kind === 'week');
  const coverWeek = doc.cover.figures.filter((f) => String(f.sectionId).startsWith('week.'));
  assert.ok(coverWeek.length >= 2, 'the report cover carries the week’s figures');
  const deckTiles = week.tiles.filter((t) => t.value != null && t.noun && t.delta && t.delta.text);
  assert.deepEqual(
    coverWeek.map((f) => [f.label, f.valueText, f.figure, f.caption, f.window.end]),
    deckTiles.slice(0, coverWeek.length).map((t) => [t.label, t.valueText, t.value, t.delta.text, t.asOf]),
  );
  assert.deepEqual(doc.deck.roster.tiles.slice(0, coverWeek.length).map((t) => t.valueText), coverWeek.map((f) => f.valueText));
  closeDatabase();
});
