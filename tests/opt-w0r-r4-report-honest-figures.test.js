'use strict';

// optimize-16 · w0r · r4-report fix round (2026-09-25).
//
// The second verifier refuted r4 on the all-captures cover:
//   (a) audience.conversation-depth was basis 'lifetime' under "all captures",
//       so "14,714 comments · all-time" stood on the cover. It counts the
//       comments THE APP CAPTURED (Elias: 14,714) — the platforms report 106,007
//       on the same posts. It is now unit 'comments captured', basis 'count',
//       and the all-captures cover refuses it.
//   (b) pitching.results-spend printed "27.1 percent accepted" over "120 of 462
//       pitches were accepted" (26.0%). The rate is accepted ÷ DECIDED (442);
//       the sentence and unit now name that base.
//   (c) The sentence printed a raw "14714" under "14,714", and "1 comment were".
//   (d) Residual: a cover figure's own source dates were not stated when they
//       end before the cover's date (Delia Weekly: momentum to 2026-09-24,
//       Spotify through 2026-09-20). DESIGN §5.7: stated per figure.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('node:url');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0r-r4-honest-'));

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
const { okSection, makeHeadline } = require('../electron/v2/report/section');
const { periodWindow } = require('../electron/v2/report/honesty');
const realSections = require('../electron/v2/report/sections');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;
const NOW = '2026-09-25T04:56:50.000Z';
const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';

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

/** Delia, cut down: Instagram captures run to 2026-09-24 (her capture clock). */
function seedDelia(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(KIT, 'Delia Marsh', NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, 'instagram', 'instagram', 1, NULL, ?, ?)`).run(KIT, NOW, NOW);
  for (const [d, v] of [['2026-09-17', 9000], ['2026-09-24', 9050]]) {
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
      VALUES (?, 'instagram', 'instagram', ?, ?, ?, '{}')`).run(KIT, d, `${d}T20:00:00.000Z`, v);
  }
}

function withStub(modRel, exportsObj, sectionRel, fn) {
  const MOD = path.join(ROOT, 'electron', 'v2', 'read-models', modRel);
  const SEC = require.resolve(`../electron/v2/report/sections/${sectionRel}`);
  const saved = require.cache[MOD];
  require.cache[MOD] = { id: MOD, filename: MOD, loaded: true, exports: exportsObj };
  delete require.cache[SEC];
  try {
    return fn(require(SEC));
  } finally {
    if (saved) require.cache[MOD] = saved; else delete require.cache[MOD];
    delete require.cache[SEC];
  }
}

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

const DEPTH_ENTRY = { id: 'audience.conversation-depth', arc: 'audience', group: 'audience', label: 'Conversation depth', unit: 'full', reads: [] };
const RESULTS_ENTRY = { id: 'pitching.results-spend', arc: 'pitching', group: 'pitching', label: 'Results & spend', unit: 'full', reads: [] };

function commentIntel(total) {
  return {
    loadCommentIntel: () => ({
      totals: { comments: total },
      depthByPlatform: [{ platform: 'instagram', weeks: [] }],
      topComments: [], repeatCommenters: [],
    }),
  };
}

// ── (a) + (c) Conversation depth is a captured count, formatted ─────────────

test('r4 fix: conversation depth under all captures is a count of comments CAPTURED, never "all-time"', () => {
  withStub('comment-intel-read-model.js', commentIntel(14714), 'audience', ({ serializeConversationDepth }) => {
    const s = serializeConversationDepth(DEPTH_ENTRY, { accountId: KIT, window: { days: 0 }, captureClock: '2026-09-21', params: {} });
    assert.equal(s.headline.figure, 14714);
    assert.equal(s.headline.unit, 'comments captured');
    assert.equal(s.headline.basis, 'count', 'a captured count is not a lifetime figure');
    assert.equal(s.headline.caption, 'comments captured');
    assert.doesNotMatch(s.headline.caption, /all-time/);
    assert.equal(s.headline.sentence, '14,714 comments were captured across this artist’s captured history.');
    assert.doesNotMatch(s.headline.sentence, /14714/, 'never the raw digits under the formatted figure');
  });
});

test('r4 fix: conversation depth over a period stays a period figure, labelled "comments captured"', () => {
  withStub('comment-intel-read-model.js', commentIntel(1), 'audience', ({ serializeConversationDepth }) => {
    const s = serializeConversationDepth(DEPTH_ENTRY, { accountId: KIT, window: { days: 7 }, captureClock: '2026-09-21', params: {} });
    assert.equal(s.headline.basis, 'period');
    assert.equal(s.headline.caption, 'comments captured · last 7 days');
    assert.equal(s.headline.sentence, '1 comment was captured in this window.', 'singular agrees');
  });
});

// ── (b) Results & spend names the decided-pitch base ────────────────────────

function pitchRoi(funnel) {
  return {
    loadPitchRoi: () => ({
      funnel: { ...funnel, perPlatform: [] },
      costs: { creditsSpent: 0, creditsRefunded: 0, costPerAcceptance: null },
      curators: [], aging: [], bySong: [],
    }),
  };
}

test('r4 fix: results & spend — the sentence and the percent share one base (Elias: 120 of 442 decided = 27.1)', () => {
  const funnel = { submitted: 462, accepted: 120, rejected: 322, pending: 20, acceptRatePct: 27.1 };
  withStub('pitch-roi-read-model.js', pitchRoi(funnel), 'pitching', ({ serializeResultsSpend }) => {
    const s = serializeResultsSpend(RESULTS_ENTRY, { accountId: KIT, window: {}, captureClock: '2026-09-21', params: {} });
    assert.equal(s.headline.figure, 27.1);
    assert.equal(s.headline.unit, 'percent of decided pitches accepted');
    assert.equal(s.headline.caption, 'percent of decided pitches accepted · all-time');
    assert.equal(s.headline.sentence, '120 of 442 decided pitches were accepted. 20 are still waiting.');
    const [, acc, dec] = /^(\d[\d,]*) of (\d[\d,]*) decided/.exec(s.headline.sentence).map((x) => Number(String(x).replace(/,/g, '')));
    assert.equal(Math.round((acc / dec) * 1000) / 10, s.headline.figure, 'the printed fraction IS the printed percent');
  });
});

test('r4 fix: results & spend — Delia 63 of 158 decided (39.9), and the no-outcome / none-accepted wordings', () => {
  withStub('pitch-roi-read-model.js', pitchRoi({ submitted: 176, accepted: 63, rejected: 95, pending: 18, acceptRatePct: 39.9 }), 'pitching', ({ serializeResultsSpend }) => {
    const s = serializeResultsSpend(RESULTS_ENTRY, { accountId: KIT, window: {}, params: {} });
    assert.equal(s.headline.sentence, '63 of 158 decided pitches were accepted. 18 are still waiting.');
  });
  withStub('pitch-roi-read-model.js', pitchRoi({ submitted: 4, accepted: 0, rejected: 0, pending: 4, acceptRatePct: null }), 'pitching', ({ serializeResultsSpend }) => {
    const s = serializeResultsSpend(RESULTS_ENTRY, { accountId: KIT, window: {}, params: {} });
    assert.equal(s.headline.figure, null, 'no decided pitch → no rate (absent, never 0)');
    assert.equal(s.headline.sentence, '4 pitches were submitted; none has an outcome yet.');
  });
  withStub('pitch-roi-read-model.js', pitchRoi({ submitted: 1, accepted: 0, rejected: 1, pending: 0, acceptRatePct: 0 }), 'pitching', ({ serializeResultsSpend }) => {
    const s = serializeResultsSpend(RESULTS_ENTRY, { accountId: KIT, window: {}, params: {} });
    assert.equal(s.headline.figure, 0, 'a measured 0% stays 0');
    assert.equal(s.headline.sentence, 'None of 1 decided pitch was accepted.');
  });
});

// ── The all-captures cover refuses a captured count ─────────────────────────

test('r4 fix: the all-captures cover carries the lifetime figure and refuses "comments captured"', () => {
  const db = freshDb();
  seedDelia(db);
  const FIX = {
    'streaming.totals-trends': (entry, ctx) => okSection(entry, ctx, {
      headline: { sentence: 'Spotify streams, all-time.', figure: 3390881, unit: 'streams', basis: 'lifetime', platform: 'spotify' },
      honesty: { asOf: ctx.captureClock },
    }),
    'audience.conversation-depth': (entry, ctx) => withStub('comment-intel-read-model.js', commentIntel(110), 'audience',
      ({ serializeConversationDepth }) => serializeConversationDepth(entry, ctx)),
  };
  const doc = composeWith(FIX, { accountId: KIT, sections: Object.keys(FIX).map((sectionId) => ({ sectionId, params: {} })), window: {} });
  assert.ok(doc.ok);
  assert.deepEqual(doc.cover.figures.map((f) => f.sectionId), ['streaming.totals-trends']);
  const w = doc.cover.withheldFigures.find((x) => x.sectionId === 'audience.conversation-depth');
  assert.ok(w, 'the captured count is withheld');
  assert.equal(w.reason, 'basis');
  assert.equal(w.basis, 'count');
});

// ── (d) Per-figure source dates ─────────────────────────────────────────────

test('r4 fix: makeHeadline keeps per-service source days (one per service, day only, unknowns dropped)', () => {
  const h = makeHeadline({
    sentence: 's', figure: 1, unit: 'streams gained', basis: 'period', window: { days: 7, start: '2026-09-18', end: '2026-09-24' },
    sources: [
      { platformKey: 'spotify', capturedAt: '2026-09-20T09:00:00.000Z' },
      { platformKey: 'applemusic', total: 5, capturedAt: '2026-09-19T03:00:00.000Z' },
      { platformKey: 'apple', capturedAt: '2026-09-18' }, // same service, older → dropped
      { platformKey: 'pandora', capturedAt: null }, // unknown → never printed as a date
    ],
  });
  assert.deepEqual(h.sources, [{ label: 'Apple Music', through: '2026-09-19' }, { label: 'Spotify', through: '2026-09-20' }]);
  assert.deepEqual(makeHeadline({ sentence: 's', figure: null, sources: [{ platformKey: 'spotify', through: '2026-09-20' }] }).sources, []);
});

test('r4 fix: Delia Weekly — momentum states Spotify/Apple Music dates under "to 2026-09-24"; a stale service is named as outside the period', async () => {
  const db = freshDb();
  seedDelia(db);
  const FIX = {
    'streaming.catalog-momentum': (entry, ctx) => okSection(entry, ctx, {
      headline: {
        sentence: 'The Quiet Acres gained the most streams.', figure: 3662, unit: 'streams gained',
        basis: 'period', window: periodWindow(ctx, 7),
        sources: [
          { platformKey: 'spotify', capturedAt: '2026-09-20T10:00:00.000Z' },
          { platformKey: 'applemusic', capturedAt: '2026-09-19T10:00:00.000Z' },
          { platformKey: 'soundcloud', capturedAt: '2026-05-25T10:00:00.000Z' },
        ],
      },
      honesty: { asOf: '2026-09-20' },
    }),
    // Instagram's own captures run to the cover's date: no per-figure note.
    'content.top-posts': (entry, ctx) => okSection(entry, ctx, {
      headline: { sentence: '0 of 1 post.', figure: 0, unit: 'posts at 2× usual or more', basis: 'period', window: periodWindow(ctx), platform: 'instagram' },
      honesty: { asOf: ctx.captureClock },
    }),
  };
  const doc = composeWith(FIX, { accountId: KIT, sections: Object.keys(FIX).map((sectionId) => ({ sectionId, params: {} })), window: { days: 7 }, preset: 'weekly' });
  assert.equal(doc.cover.periodLabel, 'last 7 days · to 2026-09-24');
  const by = Object.fromEntries(doc.cover.figures.map((f) => [f.sectionId, f]));
// 2026-09-25 optimize-16 w2b2 (u28): dates in copy are words ("Sep 19"), never ISO (§4.2).
  assert.equal(by['streaming.catalog-momentum'].sourceNote,
    'Data through: Apple Music Sep 19, Spotify Sep 20 · SoundCloud not captured in this period (last May 25)');
  assert.equal(by['content.top-posts'].sourceNote, '', 'a source that reaches the cover date needs no note');
  assert.equal(by['content.top-posts'].figure, 0, 'a real 0 stays on the cover');
  assert.ok(doc.cover.figureNotes.includes('Some sources end before Sep 24; each figure above states how far its data runs.'));

  const { renderCover } = await import(rendererUrl('screens/explore/report/document.js'));
  const html = renderCover(doc.cover, doc.sections);
  assert.match(html, /rpt-cover-fig-src">Data through: Apple Music Sep 19, Spotify Sep 20 · SoundCloud not captured in this period \(last May 25\)</);
  assert.equal((html.match(/rpt-cover-fig-src/g) || []).length, 1, 'only the figure whose sources are behind carries the line');
});

test('r4 fix: the renderer escapes a source note', async () => {
  const { renderCover } = await import(rendererUrl('screens/explore/report/document.js'));
  const html = renderCover({
    artistName: 'A', periodLabel: 'last 7 days',
    // 2026-09-25 optimize-16 w2b2 (u28): the cover refuses a figure without a
    // unit and a window (§5.7), so the fixture carries both.
    figures: [{ label: 'L', figure: 1, unit: 'streams gained', basis: 'period', window: { days: 7, start: '2026-09-18', end: '2026-09-24' }, caption: 'streams gained · last 7 days', sentence: '', sourceNote: '<img src=x onerror=alert(1)>' }],
  }, []);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('r4 fix: pitching funnel-over-time sentence leads with the acceptances its figure counts', () => {
  withStub('timeline-read-model.js', {
    loadTimeline: () => ({
      lanes: {
        pitching: [
          { date: '2026-09-01', kind: 'submitted', platform: 'submithub' },
          { date: '2026-09-02', kind: 'submitted', platform: 'submithub' },
          { date: '2026-09-09', kind: 'accepted', platform: 'submithub' },
        ],
      },
    }),
  }, 'pitching', ({ serializeLifecycle }) => {
    const entry = { id: 'pitching.lifecycle', arc: 'pitching', group: 'pitching', label: 'Funnel over time', unit: 'full', reads: [] };
    const s = serializeLifecycle(entry, { accountId: KIT, window: { days: 90 }, captureClock: '2026-09-21', params: {} });
    assert.equal(s.headline.figure, 1);
    // 2026-09-25 optimize-16 w0i: the lane counts DATED EVENTS, not pitches,
    // and now says so (was '1 pitch was accepted and 2 submitted across 2 weeks.').
    assert.equal(s.headline.sentence, '1 acceptance and 2 submissions were recorded across 2 weeks, counted by dated event.');
    assert.equal(s.headline.unit, 'acceptances recorded');
  });
});
