'use strict';

// optimize-16 · w0r · r4-report (2026-09-25) — repair round for w0-4-report.
//
// The verifier refuted w0-4 on four points; each is pinned here.
//   (1) The cover checked only the BASIS. A 7-day catalog momentum (Max 1,881,
//       "last 7 days") stood on a "last 90 days" cover, and an "all captures"
//       report carried 7-day figures (Elias: what-changed 3,001, momentum 1,881).
//       A figure now qualifies only when its WINDOW is the report period; an
//       all-captures cover carries lifetime figures only, labelled all-time.
//   (2) The renderer's cover (document.js) re-derived figures from sections in
//       arc order, so Spotify's all-time 303,422 still printed in-app. It now
//       prints the engine's cover.figures with their captions.
//   (3) Top posts: the "Ranked by" chip had no 'vsUsual' option and showed
//       "Most recent" while the engine ranked against the usual.
//   (4) asOf was sometimes an ISO instant (pitching.lifecycle
//       '2026-07-13T16:09:00.059Z') or an import time (data.what-backs-totals
//       from lastSyncedAt). Every asOf is now a YYYY-MM-DD capture day.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('node:url');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0r-r4-report-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* best effort */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { okSection } = require('../electron/v2/report/section');
const { makeHonesty, periodWindow } = require('../electron/v2/report/honesty');
const realSections = require('../electron/v2/report/sections');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;

const NOW = '2026-09-25T04:56:50.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

/** Elias Thorne, cut down: newest capture 2026-09-21 (his real capture clock). */
function seedMax(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(MAX, 'Elias Thorne', NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, 'instagram', 'instagram', 1, NULL, ?, ?)`).run(MAX, NOW, NOW);
  for (const [d, v] of [['2026-09-14', 102500], ['2026-09-21', 102900]]) {
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
      VALUES (?, 'instagram', 'instagram', ?, ?, ?, '{}')`).run(MAX, d, `${d}T20:00:00.000Z`, v);
  }
}

/**
 * composeWith(overrides, composition): composeReport with some serializers
 * replaced by fixtures that emit exactly the headlines the verifier saw on the
 * clone, so the cover rule is tested on its own, independent of read models.
 */
function composeWith(overrides, composition) {
  const idx = require.resolve('../electron/v2/report/sections');
  const composePath = require.resolve('../electron/v2/report/compose');
  const savedIdx = require.cache[idx];
  const savedCompose = require.cache[composePath];
  require.cache[idx] = {
    id: idx, filename: idx, loaded: true,
    exports: { SERIALIZERS: { ...realSections.SERIALIZERS, ...overrides } },
  };
  delete require.cache[composePath];
  try {
    return require(composePath).composeReport(composition);
  } finally {
    require.cache[idx] = savedIdx;
    if (savedCompose) require.cache[composePath] = savedCompose; else delete require.cache[composePath];
  }
}

// The headlines seen on the clone (Elias, 2026-09-21), as serializer fixtures.
const FIX = {
  // 7-day momentum regardless of the report period (params.windowDays = 7).
  'streaming.catalog-momentum': (entry, ctx) => okSection(entry, ctx, {
    headline: { sentence: 'One release gained the most streams.', figure: 1881, unit: 'streams gained',
      basis: 'period', window: periodWindow(ctx, 7) },
    honesty: { asOf: ctx.captureClock },
  }),
  // Spotify all-time catalog streams.
  'streaming.totals-trends': (entry, ctx) => okSection(entry, ctx, {
    headline: { sentence: 'Spotify streams, all-time.', figure: 303422, unit: 'streams', basis: 'lifetime', platform: 'spotify' },
    honesty: { asOf: ctx.captureClock },
  }),
  // A count over the report's own period (null window under all captures).
  'content.top-posts': (entry, ctx) => {
    const w = periodWindow(ctx);
    return okSection(entry, ctx, {
      headline: { sentence: '17 of 63 posts.', figure: 17, unit: 'posts at 2× usual or more',
        basis: w ? 'period' : 'count', window: w },
      honesty: { asOf: ctx.captureClock },
    });
  },
  // A figure that does not say what it counts.
  'data.coverage': (entry, ctx) => okSection(entry, ctx, {
    headline: { sentence: 'Unlabelled.', figure: 42, basis: 'period', window: periodWindow(ctx) },
    honesty: { asOf: ctx.captureClock },
  }),
};
const PICKS = Object.keys(FIX).map((sectionId) => ({ sectionId, params: {} }));

// ── (1) The cover checks the period, not only the basis ─────────────────────

test('r4 cover: a 90-day cover refuses a 7-day figure and a lifetime figure; only the 90-day figure stands', () => {
  const db = freshDb();
  seedMax(db);
  const doc = composeWith(FIX, { accountId: MAX, sections: PICKS, window: { days: 90 } });
  assert.ok(doc.ok);
  assert.equal(doc.cover.periodLabel, 'last 90 days · to 2026-09-21');
  assert.deepEqual(doc.cover.figures.map((f) => [f.sectionId, f.figure, f.caption]),
    [['content.top-posts', 17, 'posts at 2× usual or more · last 90 days']]);
  for (const f of doc.cover.figures) {
    assert.deepEqual(f.window, { days: 90, start: '2026-06-24', end: '2026-09-21' }, 'every cover figure is over the cover window');
  }
  const why = Object.fromEntries(doc.cover.withheldFigures.map((w) => [w.sectionId, w.reason]));
  assert.equal(why['streaming.catalog-momentum'], 'window', 'the 7-day 1,881 is refused for its window');
  assert.equal(why['streaming.totals-trends'], 'basis', '303,422 is refused as lifetime');
  assert.equal(why['data.coverage'], 'no-unit', 'a figure without a unit never reaches the cover');
  assert.ok(!doc.cover.figures.some((f) => f.figure === 303422 || f.figure === 1881));
  assert.ok(doc.cover.figureNotes.some((n) => /All-time totals are not on this cover/.test(n)));
  assert.ok(doc.cover.figureNotes.some((n) => /Catalog momentum is measured over a different span/.test(n)));
});

test('r4 cover: a Weekly (7-day) cover takes the 7-day figure — and still never the all-time 303,422', () => {
  const db = freshDb();
  seedMax(db);
  const doc = composeWith(FIX, { accountId: MAX, sections: PICKS, window: { days: 7 }, preset: 'weekly' });
  assert.equal(doc.cover.periodLabel, 'last 7 days · to 2026-09-21');
  const ids = doc.cover.figures.map((f) => f.sectionId);
  assert.ok(ids.includes('streaming.catalog-momentum'));
  assert.ok(ids.includes('content.top-posts'));
  assert.ok(!doc.cover.figures.some((f) => f.figure === 303422));
});

test('r4 cover: "all captures" carries lifetime figures only, each labelled all-time; 7-day figures are refused', () => {
  const db = freshDb();
  seedMax(db);
  const doc = composeWith(FIX, { accountId: MAX, sections: PICKS, window: {} });
  assert.equal(doc.cover.periodLabel, 'all captures');
  assert.deepEqual(doc.cover.figures.map((f) => [f.figure, f.basis, f.caption]),
    [[303422, 'lifetime', 'Spotify streams · all-time']]);
  const why = Object.fromEntries(doc.cover.withheldFigures.map((w) => [w.sectionId, w.reason]));
  assert.equal(why['streaming.catalog-momentum'], 'basis', 'a 7-day change has no place on an all-captures cover');
  assert.equal(why['content.top-posts'], 'basis');
  assert.deepEqual(doc.cover.figureNotes, ['This report covers every capture, so the cover shows all-time figures only.']);
});

test('r4 at a glance: the bare figure follows the cover rule (no 7-day number under a 90-day name)', () => {
  const db = freshDb();
  seedMax(db);
  const doc = composeWith(FIX, { accountId: MAX, sections: PICKS, window: { days: 90 } });
  assert.ok(doc.atAGlance, 'four printable sections include the page');
  const by = Object.fromEntries(doc.atAGlance.entries.map((e) => [e.sectionId, e]));
  assert.equal(by['streaming.catalog-momentum'].figure, null);
  assert.equal(by['streaming.catalog-momentum'].headline.caption, 'streams gained · last 7 days', 'still available, labelled');
  assert.equal(by['streaming.totals-trends'].figure, null);
  assert.equal(by['content.top-posts'].figure, 17);
});

// ── (2) The renderer's cover prints the engine's figures, with captions ─────

test('r4 renderer: document.js prints doc.cover.figures and captions — never a section headline on its own', async () => {
  const db = freshDb();
  seedMax(db);
  const { renderReportDocument, renderCover } = await import(rendererUrl('screens/explore/report/document.js'));
  for (const [win, label] of [[{ days: 90 }, 'last 90 days'], [{ days: 7 }, 'last 7 days']]) {
    const doc = composeWith(FIX, { accountId: MAX, sections: PICKS, window: win });
    const html = renderReportDocument(doc, { editable: false });
    const cover = html.slice(html.indexOf('rpt-page--cover'), html.indexOf('data-page-kind', html.indexOf('rpt-page--cover') + 40));
    assert.ok(cover.includes(label));
    assert.ok(!cover.includes('303,422'), `303,422 (Spotify all-time) never prints under "${label}"`);
    if (win.days === 90) assert.ok(!cover.includes('1,881'), 'the 7-day figure never prints under "last 90 days"');
    assert.match(cover, /rpt-cover-fig-unit">posts at 2× usual or more · last \d+ days</);
    // Same result from renderCover alone: sections are no longer an input.
    const alone = renderCover(doc.cover, doc.sections);
    assert.ok(!alone.includes('303,422'));
  }
  const all = composeWith(FIX, { accountId: MAX, sections: PICKS, window: {} });
  const allCover = renderCover(all.cover, all.sections);
  assert.match(allCover, /303,422/);
  // 2026-09-25 optimize-16 w0r fix round: the cover prints "all‑time" with a
  // non-breaking hyphen (U+2011) so the label never splits across lines.
  assert.match(allCover, /rpt-cover-fig-unit">Spotify streams · all\u2011time</, 'lifetime only with its label');
  assert.match(allCover, /rpt-cover-note">This report covers every capture/);
});

test('r4 renderer: no engine figures → no figure block, even when sections carry figures', async () => {
  const { renderCover } = await import(rendererUrl('screens/explore/report/document.js'));
  const html = renderCover({ artistName: 'A', periodLabel: 'last 90 days', figures: [] }, [
    { sectionId: 'x', label: 'Totals', status: 'ok', mandatory: false, headline: { sentence: 's', figure: 303422 } },
  ]);
  assert.doesNotMatch(html, /rpt-cover-figs/);
  assert.doesNotMatch(html, /303,422/);
});

// ── (3) Top posts: 'vsUsual' is an option, the default, and what the chip shows

test('r4 top posts: the chip row offers "Vs usual" first, and it is the default', async () => {
  const { TOP_POSTS_METRIC_OPTIONS, TOP_POSTS_DEFAULT_METRIC, topPostsRankedBy } = await import(rendererUrl('screens/explore/report/derive.js'));
  assert.equal(TOP_POSTS_METRIC_OPTIONS[0].id, 'vsUsual');
  assert.equal(TOP_POSTS_DEFAULT_METRIC, 'vsUsual');
  const { TOP_POSTS_METRICS } = (() => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/v2/report/sections/content.js'), 'utf8');
    const m = /TOP_POSTS_METRICS = Object\.freeze\(\[([^\]]*)\]/.exec(src);
    return { TOP_POSTS_METRICS: m[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1)) };
  })();
  assert.deepEqual(TOP_POSTS_METRIC_OPTIONS.map((o) => o.id), TOP_POSTS_METRICS, 'one option per engine sort, same order');
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/v2/report/sections/content.js'), 'utf8'),
    /TOP_POSTS_DEFAULT_METRIC = 'vsUsual'/);
  // What the engine ranks by: the reader's valid choice, else the doc's, else the default.
  assert.equal(topPostsRankedBy({}, null), 'vsUsual');
  assert.equal(topPostsRankedBy({ metric: 'mostViews' }, null), 'mostViews');
  assert.equal(topPostsRankedBy({ metric: 'bogus' }, null), 'vsUsual');
  const doc = { sections: [{ sectionId: 'content.top-posts', params: { metric: 'recent' } }] };
  assert.equal(topPostsRankedBy({}, doc), 'recent');
  assert.equal(topPostsRankedBy({ metric: 'vsUsual' }, doc), 'vsUsual', 'a fresh choice wins over a stale document');
});

test('r4 top posts: with no metric chosen, the "Vs usual" chip is the pressed one', async () => {
  const { renderReportSegment, renderReportOverlay } = await import(rendererUrl('screens/explore/report/view.js'));
  const row = { id: 'content.top-posts', arc: 'content', group: 'content', label: 'Top posts & outliers', unit: 'full', multiPick: false, mandatory: false, reads: [] };
  const sec = {
    sectionId: 'content.top-posts', group: 'content', arc: 'content', label: 'Top posts', unit: 'full', mandatory: false,
    params: { metric: 'vsUsual' }, status: 'ok', headline: { sentence: 'x', figure: null }, blocks: [],
    entities: { releaseIds: [], platformKeys: [], placeIds: [], postIds: [] }, reason: null,
    honesty: { asOf: null, scope: '', sources: [], stale: [], limits: [], orientationTotals: [], methods: [] }, bridgeBefore: null,
  };
  const ctx = {
    activeArtistId: 'a1',
    exploreRpt: { preset: '', picks: [{ sectionId: 'content.top-posts', params: {} }], catalogOpen: true },
    exploreReport: {
      read: true, doc: { ok: true, sections: [sec] }, catalog: { read: true, sections: [row] },
      saved: { read: true, compositions: [] }, recent: { read: true, exports: [] }, releases: [],
      investigations: { investigations: [], read: true },
    },
  };
  const html = renderReportSegment({}, ctx) + renderReportOverlay({}, ctx);
  const usual = /<button[^>]*data-key="metric" data-value="vsUsual"[^>]*>([^<]*)</.exec(html);
  assert.ok(usual, 'the vs-usual chip renders');
  assert.ok(usual[0].includes('aria-pressed="true"'));
  assert.equal(usual[1], 'Vs usual');
  const recent = /<button[^>]*data-key="metric" data-value="recent"[^>]*>/.exec(html);
  assert.ok(recent && recent[0].includes('aria-pressed="false"'), '"Most recent" is no longer shown as selected');
});

test('r4 top posts: the section VM reports the metric the engine actually ranked by', () => {
  const POST_HISTORY = path.join(ROOT, 'electron', 'v2', 'read-models', 'post-history-read-model.js');
  const CONTENT = require.resolve('../electron/v2/report/sections/content');
  const saved = require.cache[POST_HISTORY];
  require.cache[POST_HISTORY] = {
    id: POST_HISTORY, filename: POST_HISTORY, loaded: true,
    exports: {
      loadPostHistory: (accountId, opts) => ({
        accountId, total: 2, aggregates: null,
        posts: [
          { id: 1, platform: 'instagram', publishedAt: '2026-09-20T12:00:00.000Z', typicalMultiple: 3 },
          { id: 2, platform: 'instagram', publishedAt: '2026-09-19T12:00:00.000Z', typicalMultiple: 1 },
        ].slice(0, opts.limit),
      }),
    },
  };
  delete require.cache[CONTENT];
  try {
    const { serializeTopPosts } = require(CONTENT);
    const entry = { id: 'content.top-posts', arc: 'content', group: 'content', label: 'Top posts', unit: 'full', reads: [] };
    const base = { accountId: MAX, window: { days: 90 }, captureClock: '2026-09-21' };
    assert.equal(serializeTopPosts(entry, { ...base, params: {} }).params.metric, 'vsUsual');
    assert.equal(serializeTopPosts(entry, { ...base, params: { metric: 'nonsense' } }).params.metric, 'vsUsual');
    assert.equal(serializeTopPosts(entry, { ...base, params: { metric: 'mostViews' } }).params.metric, 'mostViews');
  } finally {
    if (saved) require.cache[POST_HISTORY] = saved; else delete require.cache[POST_HISTORY];
    delete require.cache[CONTENT];
  }
});

// ── (4) Every asOf is a YYYY-MM-DD capture day ──────────────────────────────

test('r4 asOf: makeHonesty keeps the day of an instant and refuses a non-date', () => {
  assert.equal(makeHonesty({ asOf: '2026-07-13T16:09:00.059Z' }).asOf, '2026-07-13');
  assert.equal(makeHonesty({ asOf: '2026-09-21' }).asOf, '2026-09-21');
  assert.equal(makeHonesty({ asOf: 'yesterday' }).asOf, null);
  assert.equal(makeHonesty({ asOf: '' }).asOf, null);
  assert.equal(makeHonesty({}).asOf, null);
});

test('r4 asOf: "What backs these totals" is dated by captures, never by the import instant', () => {
  const SYNC = path.join(ROOT, 'electron', 'v2', 'read-models', 'sync-read-model.js');
  const DATA = require.resolve('../electron/v2/report/sections/data');
  const saved = require.cache[SYNC];
  require.cache[SYNC] = {
    id: SYNC, filename: SYNC, loaded: true,
    exports: {
      loadSyncStatus: () => ({
        lastSyncedAt: '2026-09-25T03:10:00.000Z', // imported today; captures end earlier
        totalImports: 4,
        platforms: [
          { platformKey: 'spotify', lastSyncedAt: '2026-09-25T03:10:00.000Z', latestSourceOrigin: 'imported' },
          { platformKey: 'applemusic', lastSyncedAt: '2026-09-24T22:00:00.000Z', latestSourceOrigin: 'imported' },
        ],
      }),
    },
  };
  delete require.cache[DATA];
  try {
    const { serializeWhatBacksTotals } = require(DATA);
    const entry = { id: 'data.what-backs-totals', arc: 'data', group: 'data', label: 'What backs these totals', unit: 'half', reads: [] };
    const s = serializeWhatBacksTotals(entry, {
      accountId: MAX, artistName: 'Elias Thorne', window: { days: 90 }, captureClock: '2026-09-21', params: {},
      captureSources: [
        { platformKey: 'instagram', label: 'Instagram', through: '2026-09-21' },
        { platformKey: 'spotify', label: 'Spotify', through: '2026-09-20' },
        { platformKey: 'applemusic', label: 'Apple Music', through: '2026-09-19' },
      ],
    });
    assert.equal(s.honesty.asOf, '2026-09-20', 'the newest capture among the services it lists');
    assert.deepEqual(s.honesty.sources.map((x) => x.capturedAt), ['2026-09-20', '2026-09-19']);
    // The import time is still printed — in the lineage table, named as such.
    const lineage = s.blocks.find((b) => b.kind === 'lineage-table');
    assert.equal(lineage.data.lastSyncedAt, '2026-09-25T03:10:00.000Z');
  } finally {
    if (saved) require.cache[SYNC] = saved; else delete require.cache[SYNC];
    delete require.cache[DATA];
  }
});

test('r4 asOf: every section asOf in a composed report is a capture day on or before the clock', () => {
  const db = freshDb();
  seedMax(db);
  const { composeReport } = require('../electron/v2/report/compose');
  const { SECTIONS, COLOPHON_ID } = require('../electron/v2/report/catalog');
  const all = SECTIONS.filter((s) => s.id !== COLOPHON_ID).map((s) => ({ sectionId: s.id, params: {} }));
  for (const days of [7, 90, 0]) {
    const doc = composeReport({ accountId: MAX, sections: all, window: days ? { days } : {} });
    if (!doc.ok) continue;
    for (const s of doc.sections) {
      const a = s.honesty.asOf;
      if (a == null) continue;
      assert.match(a, /^\d{4}-\d{2}-\d{2}$/, `${s.sectionId} asOf ${a} is not a day`);
      assert.ok(a <= doc.cover.datasetClock, `${s.sectionId} asOf ${a} runs past the capture clock`);
    }
  }
});
