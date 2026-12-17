'use strict';

// optimize-16 · w0-4 (2026-09-25) — THE REPORT CONTRACT.
//
// Findings pinned here (AUDIT-FINDINGS.json):
//   ask-reports-dataset-clock-is-wall-clock / design-system-v-report-asof-
//   wallclock-fallback — Elias Thorne's cover read "last 90 days · to 2026-09-25"
//     and "from captures through 2026-09-25"; his newest capture (cloned DB,
//     MAX(snapshot_date) and MAX(release_metric_points.captured_at)) is
//     2026-09-21. The report's clock must come from captures only.
//   ask-reports-cover-lifetime-figure / data-truth-report-glance-unlabelled —
//     "Totals & trends 303,422" under "last 90 days" is Spotify's ALL-TIME
//     catalog streams (Delia: 3,390,881). Every headline now carries
//     {figure, unit, basis, window}; the cover refuses non-period figures.
//   ask-reports-top-posts-are-recent-posts — the section ranked the 10 newest
//     posts; its figure was "8 of those 10" (Elias) or the page size 10 (Delia).
//     Real clone counts over 90 days to each artist's newest capture: Elias 80
//     posts, 63 with a measurable multiple, 17 at 2× usual or more; Delia 17
//     measurable, 0 at 2×.
//   ask-reports-monthly-preset-90-days — presets carry their own period.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0-4-report-'));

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
const { composeReport, reportCatalog } = require('../electron/v2/report/compose');
const { SECTIONS, COLOPHON_ID } = require('../electron/v2/report/catalog');
const { HEADLINE_BASES, makeHeadline } = require('../electron/v2/report/section');
const { loadCaptureClock } = require('../electron/v2/report/capture-clock');
const { presetWindowDays, REPORT_PRESETS, DEFAULT_REPORT_PRESET } = require('../electron/v2/report/presets');
const { OUTLIER_MULTIPLE, countOutliers, rankByUsual } = require('../electron/v2/report/outlier-rule');
const { WINDOW_DAY_OPTIONS } = require('../electron/v2/report/honesty');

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

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, name, NOW, NOW);
}
function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, ?, ?)`).run(accountId, platformKey, basePlatform, NOW, NOW);
}
function seedSnapshot(db, accountId, platformKey, basePlatform, date, followers) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')`).run(accountId, platformKey, basePlatform, date, `${date}T20:00:00.000Z`, followers);
}
let _rel = 0;
function seedRelease(db, accountId, title) {
  _rel += 1;
  const id = `w04-rel-${_rel}`;
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2025-01-10', ?, '{}', ?, ?)`).run(id, accountId, title, `ck-w04-${_rel}`, NOW, NOW);
  return id;
}
function seedStreams(db, releaseId, accountId, platformKey, capturedAt, streams) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json, account_id)
    VALUES (?, ?, ?, ?, 'passive', '{}', ?)`).run(releaseId, platformKey, capturedAt, streams, accountId);
}

/**
 * Elias Thorne's shape, cut down: follower captures through 2026-09-21, Spotify
 * stream captures through 2026-09-20 ending on his real all-time 303,422,
 * Apple Music through 2026-09-19 under both of its collector keys. The test
 * runs on a wall clock later than every one of these dates.
 */
function seedMaxLike(db) {
  seedAccount(db, MAX, 'Elias Thorne');
  seedPlatform(db, MAX, 'instagram', 'instagram');
  seedPlatform(db, MAX, 'apple', 'apple');
  for (const [d, v] of [['2026-06-20', 100000], ['2026-07-20', 101000], ['2026-08-20', 102000], ['2026-09-14', 102500], ['2026-09-21', 102900]]) {
    seedSnapshot(db, MAX, 'instagram', 'instagram', d, v);
  }
  seedSnapshot(db, MAX, 'apple', 'apple', '2026-09-19', 5000);
  const rel = seedRelease(db, MAX, 'The Daydreamer');
  seedStreams(db, rel, MAX, 'spotify', '2026-06-01', 282719);
  seedStreams(db, rel, MAX, 'spotify', '2026-09-20', 303422);
  seedStreams(db, rel, MAX, 'applemusic', '2026-06-01', 40000);
  seedStreams(db, rel, MAX, 'applemusic', '2026-09-19', 42024);
}

const MONTHLY_SECTIONS = [
  'period.what-changed', 'streaming.totals-trends', 'streaming.catalog-momentum',
  'content.top-posts', 'audience.reference', 'data.coverage',
].map((sectionId) => ({ sectionId, params: {} }));

// ── 1 · The capture clock ───────────────────────────────────────────────────

test('w0-4 clock: the capture clock is the artist’s newest capture, never the wall clock', () => {
  const db = freshDb();
  seedMaxLike(db);
  const clock = loadCaptureClock(MAX);
  assert.equal(clock.asOf, '2026-09-21');
  const byLabel = Object.fromEntries(clock.sources.map((s) => [s.label, s]));
  assert.equal(byLabel.Spotify.through, '2026-09-20');
  assert.equal(byLabel.Spotify.behindDays, 1);
  assert.equal(byLabel.Instagram.through, '2026-09-21');
  // `apple` (snapshots) and `applemusic` (streams) are one service, printed once.
  assert.equal(clock.sources.filter((s) => s.label === 'Apple Music').length, 1);
  assert.equal(byLabel['Apple Music'].through, '2026-09-19');
});

test('w0-4 clock: a capture dated in the future cannot become the clock', () => {
  const db = freshDb();
  seedMaxLike(db);
  seedSnapshot(db, MAX, 'tiktok', 'tiktok', '2031-01-01', 1);
  assert.equal(loadCaptureClock(MAX, { today: '2026-09-25' }).asOf, '2026-09-21');
});

test('w0-4 clock: the cover is dated from captures — "to 2026-09-21", not the day the report was made', () => {
  const db = freshDb();
  seedMaxLike(db);
  const doc = composeReport({ accountId: MAX, sections: MONTHLY_SECTIONS, window: { days: 90 } });
  assert.ok(doc.ok, JSON.stringify(doc.refusal || {}));
  assert.equal(doc.cover.datasetClock, '2026-09-21');
  assert.equal(doc.cover.periodLabel, 'last 90 days · to 2026-09-21');
  assert.equal(doc.cover.windowEnd, '2026-09-21');
  assert.equal(doc.cover.windowStart, '2026-06-24');
  const today = new Date().toISOString().slice(0, 10);
  assert.ok(doc.cover.datasetClock < today, 'the clock is behind the wall clock, as the data is');
  // No section, and not the colophon, may claim captures past the newest one.
  for (const s of doc.sections) {
    const a = s.honesty.asOf;
    if (a == null) continue;
    assert.ok(String(a).slice(0, 10) <= '2026-09-21', `${s.sectionId} asOf ${a} runs past the newest capture`);
  }
  assert.equal(doc.colophon.honesty.asOf, '2026-09-21');
  // Per-source freshness rides on the cover.
  const spotify = doc.cover.sourcesThrough.find((s) => s.label === 'Spotify');
  assert.deepEqual([spotify.through, spotify.behindDays], ['2026-09-20', 1]);
});

test('w0-4 clock: an artist with no capture at all has no clock, never today', () => {
  const db = freshDb();
  seedAccount(db, 'w04-empty', 'Nobody Yet');
  const doc = composeReport({ accountId: 'w04-empty', sections: [{ sectionId: 'data.coverage' }], window: { days: 30 } });
  if (doc.ok) {
    assert.equal(doc.cover.datasetClock, null);
    assert.equal(doc.cover.periodLabel, 'last 30 days');
  } else {
    assert.equal(doc.refusal.reason, 'nothing-to-compose');
  }
});

// ── 2 · The headline contract and the cover's refusal ───────────────────────

test('w0-4 headline: Spotify’s 303,422 is labelled lifetime and the cover refuses it', () => {
  const db = freshDb();
  seedMaxLike(db);
  const doc = composeReport({ accountId: MAX, sections: MONTHLY_SECTIONS, window: { days: 90 } });
  const tt = doc.sections.find((s) => s.sectionId === 'streaming.totals-trends');
  // numbers-17 (owner ruling 2026-10-12): the headline is the COMBINED
  // cumulative total (Spotify 303,422 + Apple Music 42,024), the per-service
  // figures in the 'streams-combined' block beside it.
  assert.equal(tt.headline.figure, 303422 + 42024);
  assert.equal(tt.headline.basis, 'lifetime');
  assert.equal(tt.headline.unit, 'streams');
  assert.equal(tt.headline.platform, null);
  assert.equal(tt.headline.caption, 'streams · all-time');
  const comb = tt.blocks.find((b) => b.kind === 'streams-combined');
  assert.deepEqual(comb.data.services.map((x) => [x.platform, x.lifetime]), [['spotify', 303422], ['applemusic', 42024]]);
  assert.doesNotMatch(tt.headline.sentence, /this period\./, 'the sentence no longer claims the period');

  assert.ok(doc.cover.figures.every((f) => f.basis === 'period'), 'the cover carries period figures only');
  assert.ok(!doc.cover.figures.some((f) => f.figure === 303422 + 42024));
  assert.ok(doc.cover.withheldFigures.some((w) => w.sectionId === 'streaming.totals-trends' && w.basis === 'lifetime'),
    'the refused figure is named, not silently dropped');
  if (doc.atAGlance) {
    const e = doc.atAGlance.entries.find((x) => x.sectionId === 'streaming.totals-trends');
    assert.equal(e.figure, null, 'no bare lifetime number under the period’s name');
    assert.equal(e.headline.caption, 'streams · all-time', 'a surface may print it only with its label');
  }
});

test('w0-4 headline: every figure in every section says its unit and basis', () => {
  const db = freshDb();
  seedMaxLike(db);
  const all = SECTIONS.filter((s) => s.id !== COLOPHON_ID).map((s) => ({ sectionId: s.id, params: {} }));
  for (const days of [7, 90, 0]) {
    const doc = composeReport({ accountId: MAX, sections: all, window: days ? { days } : {} });
    assert.ok(doc.ok);
    for (const s of doc.sections) {
      const h = s.headline;
      if (!h || h.figure == null) continue;
      assert.ok(h.unit, `${s.sectionId} figure ${h.figure} has no unit`);
      assert.ok(HEADLINE_BASES.includes(h.basis), `${s.sectionId} figure has no basis`);
      if (h.basis === 'period') assert.ok(h.window && h.window.days > 0, `${s.sectionId} period figure has no window`);
      if (h.basis === 'latest') assert.ok(h.window && h.window.end, `${s.sectionId} latest figure has no capture date`);
      assert.ok(h.caption, `${s.sectionId} figure has no caption`);
    }
  }
});

test('w0-4 headline: makeHeadline — a figure with no basis gets none, and absent stays absent', () => {
  const h = makeHeadline({ sentence: 'x', figure: 12 });
  assert.equal(h.basis, null);
  assert.equal(makeHeadline({ sentence: 'x', figure: null, unit: 'posts', basis: 'period' }).unit, null);
  assert.equal(makeHeadline({ sentence: 'x', figure: 0, unit: 'posts', basis: 'period', window: { days: 7, start: '2026-09-15', end: '2026-09-21' } }).caption,
    'posts · last 7 days');
});

// ── 3 · One outlier rule; top posts rank against the account's usual ───────

const POST_HISTORY = path.join(__dirname, '..', 'electron', 'v2', 'read-models', 'post-history-read-model.js');

function withPostHistory(population, fn) {
  const saved = require.cache[POST_HISTORY];
  const calls = [];
  require.cache[POST_HISTORY] = {
    id: POST_HISTORY, filename: POST_HISTORY, loaded: true,
    exports: {
      loadPostHistory: (accountId, opts) => {
        calls.push(opts);
        const rows = opts.sort === 'recent' ? population : population.slice(0, opts.limit);
        return { accountId, total: population.length, posts: rows.slice(0, opts.limit), aggregates: null };
      },
    },
  };
  try {
    const { serializeTopPosts } = require('../electron/v2/report/sections/content');
    return fn(serializeTopPosts, calls);
  } finally {
    if (saved) require.cache[POST_HISTORY] = saved; else delete require.cache[POST_HISTORY];
  }
}

const TOP_ENTRY = { id: 'content.top-posts', arc: 'content', group: 'content', label: 'Top posts & outliers', unit: 'full', reads: [] };

// Real clone counts, synthetic multiples: Elias 80 posts / 63 measurable / 17 ≥ 2×.
function maxPopulation() {
  const posts = [];
  for (let i = 0; i < 80; i += 1) {
    const day = String(21 - (i % 20)).padStart(2, '0');
    let m = null;
    if (i < 63) m = i < 17 ? 2 + (i * 0.25) : 0.2 + (i % 17) * 0.1; // 17 at ≥2×, 46 below
    posts.push({ id: i + 1, platform: 'instagram', publishedAt: `2026-09-${day}T12:00:00.000Z`, typicalMultiple: m });
  }
  return posts;
}
// Delia: 17 measurable posts, none at 2× (the old code printed the page size, 10).
function deliaPopulation() {
  return Array.from({ length: 17 }, (_, i) => ({
    id: 100 + i, platform: 'facebook', publishedAt: `2026-09-${String(24 - i).padStart(2, '0')}T12:00:00.000Z`,
    typicalMultiple: 0.3 + i * 0.09,
  }));
}

test('w0-4 top posts: Elias — "17 of 63" over the whole period, ranked by multiple, capture-anchored dates', () => {
  withPostHistory(maxPopulation(), (serialize, calls) => {
    const ctx = { accountId: MAX, artistName: 'Elias Thorne', window: { days: 90 }, captureClock: '2026-09-21', params: {} };
    const s = serialize(TOP_ENTRY, ctx);
    assert.equal(s.status, 'ok');
    assert.equal(s.headline.figure, 17);
    assert.equal(s.headline.basis, 'period');
    assert.deepEqual(s.headline.window, { days: 90, start: '2026-06-24', end: '2026-09-21' });
    assert.match(s.headline.sentence, /^17 of 63 posts published in the last 90 days reached 2× or more/);
    // The period read is anchored on the capture clock, never on today.
    assert.equal(calls[0].startDate, '2026-06-24');
    assert.equal(calls[0].asOfDate, '2026-09-21');
    assert.equal(calls[0].rangeDays, undefined);
    // Default ranking is against the account's usual, not recency.
    const rows = s.blocks.find((b) => b.kind === 'post-table').data;
    assert.equal(rows.length, 10);
    for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i - 1].typicalMultiple >= rows[i].typicalMultiple);
    assert.ok(s.honesty.limits.some((l) => l.what === 'posts with a measurable multiple' && l.counted === 63 && l.of === 80));
  });
});

test('w0-4 top posts: Delia — "0 of 17" is a counted zero, never the page size', () => {
  withPostHistory(deliaPopulation(), (serialize) => {
    const ctx = { accountId: 'k', artistName: 'Delia Marsh', window: { days: 90 }, captureClock: '2026-09-24', params: {} };
    const s = serialize(TOP_ENTRY, ctx);
    assert.equal(s.headline.figure, 0);
    assert.notEqual(s.headline.figure, 10);
    assert.match(s.headline.sentence, /^0 of 17 posts/);
  });
});

test('w0-4 top posts: "Most recent" stays an explicit choice, and still counts the whole period', () => {
  withPostHistory(maxPopulation(), (serialize, calls) => {
    const ctx = { accountId: MAX, window: { days: 90 }, captureClock: '2026-09-21', params: { metric: 'recent' } };
    const s = serialize(TOP_ENTRY, ctx);
    assert.equal(s.headline.figure, 17);
    assert.match(s.blocks[0].caption, /Most recent first/);
    assert.equal(calls.length, 2, 'one population read, one page read');
  });
});

test('w0-4 outlier rule: one threshold, unmeasured posts are neither outliers nor non-outliers', () => {
  assert.equal(OUTLIER_MULTIPLE, 2);
  assert.deepEqual(countOutliers([{ typicalMultiple: 2 }, { typicalMultiple: 1.99 }, { typicalMultiple: null }, {}]),
    { outliers: 1, measured: 2, unmeasured: 2 });
  const ranked = rankByUsual([
    { id: 'a', typicalMultiple: null, publishedAt: '2026-09-01' },
    { id: 'b', typicalMultiple: 1.2 },
    { id: 'c', typicalMultiple: 4 },
    { id: 'd', typicalMultiple: null, publishedAt: '2026-09-10' },
  ]);
  assert.deepEqual(ranked.map((p) => p.id), ['c', 'b', 'd', 'a']);
});

// ── 4 · Presets carry their own period ──────────────────────────────────────

test('w0-4 presets: Weekly 7 days (the default), Monthly 30, Quarterly 90', () => {
  assert.equal(DEFAULT_REPORT_PRESET, 'weekly');
  assert.equal(presetWindowDays('weekly'), 7);
  assert.equal(presetWindowDays('monthly'), 30);
  assert.equal(presetWindowDays('quarterly'), 90);
  assert.ok(WINDOW_DAY_OPTIONS.includes(7), '7 days is a period the report can be set to');
  const cat = reportCatalog();
  assert.equal(cat.defaultPreset, 'weekly');
  assert.equal(cat.presets.find((p) => p.id === 'monthly').windowDays, 30);
  const known = new Set(SECTIONS.map((s) => s.id));
  for (const p of REPORT_PRESETS) for (const id of p.sections) assert.ok(known.has(id), `${p.id} names unknown ${id}`);
});

// 2026-09-25 optimize-16 w0 fix round: this test used to call composeReport
// with `window` undefined, a value the IPC path never produces —
// validateComposeRequest turns an absent window into `{}` ("all captures"). It
// now goes through the validator, and pins the contract: the COMPOSER writes
// the preset's own `windowDays` (from reportCatalog().presets) into
// `window.days`; the engine never infers a period from the preset id.
test('w0-4 presets: through the IPC validator, a preset’s period reaches the cover as window.days', () => {
  const db = freshDb();
  seedMaxLike(db);
  const { validateComposeRequest } = require('../electron/shared/validate');
  const cat = reportCatalog();
  for (const [id, days] of [['weekly', 7], ['monthly', 30], ['quarterly', 90]]) {
    const preset = cat.presets.find((p) => p.id === id);
    const req = validateComposeRequest({
      preset: id,
      sections: preset.sections.map((sectionId) => ({ sectionId, params: {} })),
      window: { days: preset.windowDays },
    });
    assert.deepEqual(req.window, { days });
    const doc = composeReport({ accountId: MAX, ...req });
    assert.equal(doc.cover.windowDays, days, `${id} composes its own period`);
    assert.equal(doc.cover.periodLabel, `last ${days} days · to 2026-09-21`);
  }
  // The validator makes an absent window `{}`, which is also the reader's
  // explicit "all captures". The engine cannot tell them apart, so it must not
  // fill either from the preset — the composer always sends window.days.
  const absent = validateComposeRequest({ preset: 'monthly', sections: MONTHLY_SECTIONS });
  assert.deepEqual(absent.window, {});
  assert.equal(composeReport({ accountId: MAX, ...absent }).cover.windowDays, 0);
  const allCaptures = validateComposeRequest({ preset: 'monthly', sections: MONTHLY_SECTIONS, window: { days: 0 } });
  assert.equal(composeReport({ accountId: MAX, ...allCaptures }).cover.periodLabel, 'all captures');
  // A span the reader picked after the preset wins.
  const chosen = validateComposeRequest({ preset: 'weekly', sections: MONTHLY_SECTIONS, window: { days: 90 } });
  assert.equal(composeReport({ accountId: MAX, ...chosen }).cover.windowDays, 90);
});

// ── 5 · The briefing's window ends on a capture date ────────────────────────

test('w0-4 briefing: with no injected clock the window ends on the newest capture; generatedAt is only a build stamp', () => {
  const db = freshDb();
  seedMaxLike(db);
  const { loadBriefing } = require('../electron/v2/read-models/briefing-read-model');
  const b = loadBriefing(MAX, { windowDays: 7 });
  assert.equal(b.asOfDate, '2026-09-21');
  assert.equal(b.windowStart, '2026-09-15');
  assert.equal(b.dataThrough, '2026-09-21');
  assert.ok(b.generatedAt > b.asOfDate, 'the build stamp is not a data date');
  const pinned = loadBriefing(MAX, { windowDays: 7, asOfDate: '2026-09-14' });
  assert.equal(pinned.asOfDate, '2026-09-14');
  assert.equal(pinned.dataThrough, '2026-09-14');
});

// ── 6 · Fix round (2026-09-25): counts under their stated window ────────────

function seedComment(db, accountId, postId, externalId, postedAt, capturedAt) {
  db.prepare(`INSERT INTO comments (account_id, platform_key, base_platform, post_id,
      external_comment_id, external_post_id, author_name, text, posted_at, captured_at, likes, replies, payload_json)
    VALUES (?, 'tiktok', 'tiktok', ?, ?, ?, 'fan', 'nice', ?, ?, NULL, NULL, '{}')`)
    .run(accountId, postId, externalId, String(postId), postedAt, capturedAt);
}
let _post = 0;
function seedTikTokPost(db, accountId, publishedAt) {
  _post += 1;
  const info = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
      post_type, caption, published_at, indexed_at)
    VALUES (?, 'tiktok', 'tiktok', ?, ?, 'video', ?, ?, ?)`)
    .run(accountId, `w04-tt-${_post}`, `tiktok:w04-tt-${_post}`, `Post ${_post}`, publishedAt, NOW);
  return Number(info.lastInsertRowid);
}
function seedPostPoint(db, postId, capturedAt, views, shares) {
  db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, shares, saves, payload_json)
    VALUES (?, (SELECT account_id FROM posts WHERE id = ?), ?, 1, 1, ?, ?, NULL, '{}')`)
    .run(postId, postId, capturedAt, views, shares);
}

test('w0-4 conversation depth: the comment count is read over the window the headline states, ending on the newest capture', () => {
  // Clone: Elias's 7-day report printed "272 comments · last 7 days" (2026-09-15
  // to 2026-09-21) — a count read over a wall-clock window. The comments
  // posted inside 2026-09-15..2026-09-21 on the clone number 383.
  const db = freshDb();
  seedMaxLike(db);
  seedPlatform(db, MAX, 'tiktok', 'tiktok');
  const post = seedTikTokPost(db, MAX, '2026-09-10T12:00:00.000Z');
  seedComment(db, MAX, post, 'c-before', '2026-09-14T23:30:00.000Z', '2026-09-15T01:00:00.000Z'); // one day before the window
  seedComment(db, MAX, post, 'c-first', '2026-09-15T00:30:00.000Z', '2026-09-15T01:00:00.000Z');  // the window's first day
  seedComment(db, MAX, post, 'c-last', '2026-09-21T22:00:00.000Z', '2026-09-21T23:00:00.000Z');   // its last day
  const doc = composeReport({ accountId: MAX, sections: [{ sectionId: 'audience.conversation-depth', params: {} }], window: { days: 7 } });
  const s = doc.sections.find((x) => x.sectionId === 'audience.conversation-depth');
  assert.equal(s.status, 'ok');
  assert.deepEqual(s.headline.window, { days: 7, start: '2026-09-15', end: '2026-09-21' });
  assert.equal(s.headline.figure, 2, 'exactly the comments inside 2026-09-15..2026-09-21');
  // 2026-09-25 optimize-16 w0r: the unit is 'comments captured' — the app's
  // captured comments, not the platforms' reported comment counts.
  assert.equal(s.headline.caption, 'comments captured · last 7 days');
  assert.ok(s.honesty.methods.some((m) => /from 2026-09-15 to 2026-09-21 \(7 days/.test(m)));
  // All captures: every captured comment. 2026-09-25 optimize-16 w0r: basis
  // 'count', not 'lifetime' — a captured count is not an all-time figure, and
  // the all-captures cover refuses it.
  const all = composeReport({ accountId: MAX, sections: [{ sectionId: 'audience.conversation-depth', params: {} }], window: {} });
  const a = all.sections.find((x) => x.sectionId === 'audience.conversation-depth');
  assert.equal(a.headline.figure, 3);
  assert.equal(a.headline.basis, 'count');
  assert.ok(!all.cover.figures.some((f) => f.sectionId === 'audience.conversation-depth'));
});

test('w0-4 conversation depth: a 1-day period the loader cannot express is stated as the 2 days actually counted', () => {
  const db = freshDb();
  seedMaxLike(db);
  seedPlatform(db, MAX, 'tiktok', 'tiktok');
  const post = seedTikTokPost(db, MAX, '2026-09-10T12:00:00.000Z');
  seedComment(db, MAX, post, 'c-20', '2026-09-20T12:00:00.000Z', '2026-09-20T13:00:00.000Z');
  seedComment(db, MAX, post, 'c-21', '2026-09-21T12:00:00.000Z', '2026-09-21T13:00:00.000Z');
  const doc = composeReport({ accountId: MAX, sections: [{ sectionId: 'audience.conversation-depth', params: {} }], window: { days: 1 } });
  const s = doc.sections.find((x) => x.sectionId === 'audience.conversation-depth');
  assert.deepEqual(s.headline.window, { days: 2, start: '2026-09-20', end: '2026-09-21' });
  assert.equal(s.headline.figure, 2);
});

test('w0-4 headline: a "latest" figure carries the capture date of its reading (trajectories, share-led)', () => {
  const db = freshDb();
  seedMaxLike(db);
  seedPlatform(db, MAX, 'tiktok', 'tiktok');
  for (let i = 0; i < 3; i += 1) {
    const id = seedTikTokPost(db, MAX, `2026-09-1${5 + i}T12:00:00.000Z`);
    seedPostPoint(db, id, '2026-09-18T10:00:00.000Z', 1000 * (i + 1), 5 * (i + 1));
    seedPostPoint(db, id, '2026-09-20T10:00:00.000Z', 2000 * (i + 1), 12 * (i + 1));
  }
  const doc = composeReport({
    accountId: MAX,
    sections: [{ sectionId: 'content.trajectories', params: {} }, { sectionId: 'content.share-led', params: {} }],
    window: { days: 30 },
  });
  for (const id of ['content.trajectories', 'content.share-led']) {
    const s = doc.sections.find((x) => x.sectionId === id);
    assert.equal(s.status, 'ok', `${id} ${s.status}`);
    assert.equal(s.headline.basis, 'latest');
    assert.deepEqual(s.headline.window, { end: '2026-09-20' }, `${id} states the date of its reading`);
    assert.match(s.headline.caption, /latest capture, 2026-09-20$/);
  }
  assert.equal(doc.sections.find((x) => x.sectionId === 'content.trajectories').headline.figure, 6000);
});
