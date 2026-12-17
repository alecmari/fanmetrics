'use strict';

// 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum); fixtures carry their one service lane (weekly.perPlatform / services), as the read model supplies it.

// S6 (owner ruling 10.6d) — the young-subject age guard for window-over-window
// growth percents.
//
// Verified case: release "September" (released 2026-05-08) rendered "+500.2%"
// with a double-▲▲ badge — the +16,192/90d absolute gain was real, but the
// PRIOR 90-day period barely existed (the release was only days old at the
// window's start), so the percent was arithmetically correct and analytically
// meaningless.
//
// RULE: a subject whose lifetime start (release date) falls inside ~2x the
// window (measured back from the subject's own latest capture, never wall
// clock) renders NO growth percent — a typed note instead. The absolute delta
// still renders.
//
// This file pins TWO layers, matching the "implement once, every consumer
// inherits it" mechanic:
//   1. electron/v2/read-models/discography-read-model.js — the shared
//      `_isYoungForWindow`/`_guardYoungPct` guard and the threshold boundary,
//      both as pure-function unit tests and as full loadDiscography/
//      loadReleaseDetail integration fixtures (catalog momentum's source).
//   2. renderer/social/screens/explore/families/growth.js — the Explore
//      growth family's own derivation (which independently recomputes its
//      percent from lifetime/gained) honors the SAME `youngGuard` flag the
//      read model hands it, renders the typed note, and the ▲▲ amplified
//      badge class is gone entirely (design law B-2).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ── Layer 1 · electron/v2/read-models/discography-read-model.js ────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 's6-young-guard-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadDiscography, loadReleaseDetail,
  YOUNG_SUBJECT_WINDOW_MULTIPLE, _isYoungForWindow, _guardYoungPct,
} = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `s6-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, null, NOW, NOW);
}

function seedRelease(db, id, accountId, title, releaseDate) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseDate, `title:${id}`, NOW, NOW);
}

function seedPoint(db, releaseId, platformKey, capturedAt, streams) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, saves, playlist_adds, source, payload_json)
    VALUES (?, ?, ?, ?, NULL, NULL, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

const A1 = 'aaaaaaaa-0000-0000-0000-0000000000e1';
const DAY_MS = 24 * 60 * 60 * 1000;
const isoDaysAfter = (baseIso, days) => new Date(new Date(baseIso).getTime() + days * DAY_MS).toISOString();
const dateOnly = (iso) => iso.slice(0, 10);

// ── 1a · _isYoungForWindow — pure boundary math ─────────────────────────────

test('S6: YOUNG_SUBJECT_WINDOW_MULTIPLE is 2 (the owner-ruled threshold)', () => {
  assert.equal(YOUNG_SUBJECT_WINDOW_MULTIPLE, 2);
});

test('S6: _isYoungForWindow — just INSIDE 2x the window is young', () => {
  const windowMs = 90 * DAY_MS;
  const release = '2026-01-01T00:00:00.000Z';
  const anchor = new Date(new Date(release).getTime() + windowMs * 2 - 1).toISOString(); // 1ms short of 180d
  assert.equal(_isYoungForWindow(release, anchor, windowMs), true);
});

test('S6: _isYoungForWindow — exactly AT 2x the window is NOT young (strict <)', () => {
  const windowMs = 90 * DAY_MS;
  const release = '2026-01-01T00:00:00.000Z';
  const anchor = new Date(new Date(release).getTime() + windowMs * 2).toISOString(); // exactly 180d
  assert.equal(_isYoungForWindow(release, anchor, windowMs), false);
});

test('S6: _isYoungForWindow — just OUTSIDE 2x the window is NOT young', () => {
  const windowMs = 90 * DAY_MS;
  const release = '2026-01-01T00:00:00.000Z';
  const anchor = new Date(new Date(release).getTime() + windowMs * 2 + 1).toISOString();
  assert.equal(_isYoungForWindow(release, anchor, windowMs), false);
});

test('S6: _isYoungForWindow — the all-time window (windowMs=0) is never young', () => {
  assert.equal(_isYoungForWindow('2026-01-01', '2026-01-02', 0), false);
});

test('S6: _isYoungForWindow — a missing release date or anchor never asserts youth', () => {
  assert.equal(_isYoungForWindow(null, '2026-06-01', 90 * DAY_MS), false);
  assert.equal(_isYoungForWindow('2026-01-01', null, 90 * DAY_MS), false);
  assert.equal(_isYoungForWindow(undefined, undefined, 90 * DAY_MS), false);
});

// ── 1b · _guardYoungPct — never touches abs, only overrides a real pct ─────

test('S6: _guardYoungPct nulls pct and stamps pctReason when the guard fires, leaves abs untouched', () => {
  const delta = { current: 5000, prior: 500, abs: 4500, pct: 900, anchorDate: '2026-01-10' };
  const out = _guardYoungPct(delta, '2026-01-01', '2026-06-01', 90 * DAY_MS); // ~151d old, < 180d
  assert.equal(out.pct, null);
  assert.equal(out.pctReason, 'young');
  assert.equal(out.abs, 4500);
  assert.equal(out.current, 5000);
  assert.equal(out.prior, 500);
  assert.notEqual(out, delta, 'never mutates the input — returns a new object');
  assert.equal(delta.pct, 900, 'the original object is untouched');
});

test('S6: _guardYoungPct is a no-op (same object) when pct is already null', () => {
  const delta = { current: 0, prior: null, abs: null, pct: null, anchorDate: null };
  const out = _guardYoungPct(delta, '2026-01-01', '2026-06-01', 90 * DAY_MS);
  assert.equal(out, delta);
});

test('S6: _guardYoungPct is a no-op when the release is old enough', () => {
  const delta = { current: 5000, prior: 500, abs: 4500, pct: 900, anchorDate: '2026-01-10' };
  const out = _guardYoungPct(delta, '2025-01-01', '2026-06-01', 90 * DAY_MS); // well over 180d
  assert.equal(out, delta);
  assert.equal(out.pct, 900);
});

// ── 2a · loadDiscography — the catalog-momentum boundary, real DB fixture ──

test('S6: loadDiscography — a release born just inside 2x the window gets NO percent, typed reason, real abs', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const latestCapIso = '2026-06-30T00:00:00.000Z';
  const releaseDateIso = isoDaysAfter(latestCapIso, -179); // 179 days before latest capture — INSIDE 180d (2x90)
  const earlyCapIso = isoDaysAfter(latestCapIso, -170);    // <= cutoff (90d before latest), a valid prior anchor

  seedRelease(db, 'r-inside', A1, 'September', dateOnly(releaseDateIso));
  seedPoint(db, 'r-inside', 'spotify', earlyCapIso, 500);
  seedPoint(db, 'r-inside', 'spotify', latestCapIso, 5000);

  const result = loadDiscography(A1, { windowDays: 90 });
  const row = result.releases.find((r) => r.id === 'r-inside');
  assert.ok(row, 'release is present in the list');
  assert.equal(row.combinedGain.pct, null, 'the percent is guarded to null');
  assert.equal(row.combinedGain.pctReason, 'young');
  assert.equal(row.combinedGain.gain, 4500, 'the absolute gain is untouched and real');
});

test('S6: loadDiscography — a release born just outside 2x the window keeps its real percent', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const latestCapIso = '2026-06-30T00:00:00.000Z';
  const releaseDateIso = isoDaysAfter(latestCapIso, -181); // 181 days before latest — OUTSIDE 180d
  const earlyCapIso = isoDaysAfter(latestCapIso, -170);

  seedRelease(db, 'r-outside', A1, 'Older Release', dateOnly(releaseDateIso));
  // 2026-09-24 optimize-16 U26: the young guard also needs EVIDENCE — a capture reaching back to the prior window's start (anchor − 2·window) — so this percent-renders fixture observes one earlier point.
  seedPoint(db, 'r-outside', 'spotify', isoDaysAfter(latestCapIso, -180), 400);
  seedPoint(db, 'r-outside', 'spotify', earlyCapIso, 500);
  seedPoint(db, 'r-outside', 'spotify', latestCapIso, 5000);

  const result = loadDiscography(A1, { windowDays: 90 });
  const row = result.releases.find((r) => r.id === 'r-outside');
  assert.ok(row);
  assert.equal(row.combinedGain.pct, 900, 'the real percent renders — (4500/500)*100');
  assert.equal(row.combinedGain.pctReason, null);
  assert.equal(row.combinedGain.gain, 4500);
});

// ── 2b · loadReleaseDetail (standalone) — the fixed 7-day window (threshold 14d) ──

test('S6: loadReleaseDetail — standalone release just inside the 14-day (2x7d) guard has no deltaPct', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const latestCapIso = '2026-06-30T00:00:00.000Z';
  const releaseDateIso = isoDaysAfter(latestCapIso, -13); // 13 days old — inside 14d
  const earlyCapIso = isoDaysAfter(latestCapIso, -10);    // <= 7d-before-latest cutoff (2026-06-23)

  seedRelease(db, 'rd-inside', A1, 'Young Single', dateOnly(releaseDateIso));
  seedPoint(db, 'rd-inside', 'spotify', earlyCapIso, 100);
  seedPoint(db, 'rd-inside', 'spotify', latestCapIso, 1000);

  const detail = loadReleaseDetail(A1, 'rd-inside');
  const totalCard = detail.summary.find((c) => c.label === 'Total streams');
  assert.equal(totalCard.deltaPct, null);
  assert.equal(totalCard.deltaPctReason, 'young');
  assert.equal(totalCard.delta, 900, 'the absolute delta still renders');
});

test('S6: loadReleaseDetail — standalone release just outside the 14-day guard keeps its deltaPct', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const latestCapIso = '2026-06-30T00:00:00.000Z';
  const releaseDateIso = isoDaysAfter(latestCapIso, -15); // 15 days old — outside 14d
  const earlyCapIso = isoDaysAfter(latestCapIso, -10);

  seedRelease(db, 'rd-outside', A1, 'Older Single', dateOnly(releaseDateIso));
  // 2026-09-24 optimize-16 U26: the young guard also needs EVIDENCE — a capture reaching back to the prior window's start (anchor − 2·window) — so this percent-renders fixture observes one earlier point.
  seedPoint(db, 'rd-outside', 'spotify', isoDaysAfter(latestCapIso, -14), 50);
  seedPoint(db, 'rd-outside', 'spotify', earlyCapIso, 100);
  seedPoint(db, 'rd-outside', 'spotify', latestCapIso, 1000);

  const detail = loadReleaseDetail(A1, 'rd-outside');
  const totalCard = detail.summary.find((c) => c.label === 'Total streams');
  assert.equal(totalCard.deltaPct, 900);
  assert.equal(totalCard.deltaPctReason, null);
  assert.equal(totalCard.delta, 900);
});

// ── 3 · renderer/social/screens/explore/families/growth.js ─────────────────

const ROOT = path.resolve(__dirname, '..');
async function loadGrowth() {
  return import('file://' + path.resolve(ROOT, 'renderer', 'social', 'screens', 'explore', 'families', 'growth.js'));
}

const GROWTH_PARAMS = { growth: { win: '90', rank: 'gained' } };

test('S6 / growth.js: loadGrowthFamilyVM carries the read model\'s weekDeltaReason through as youngGuard', async () => {
  const { loadGrowthFamilyVM, GROWTH_WINDOWS } = await loadGrowth();
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async () => ({
            releases: [
              { id: 'r1', title: 'September', releaseType: 'single', releaseDate: '2026-05-08',
                total: 20000, weekAbs: 16192, weekly: { perPlatform: [{ platform: 'spotify', abs: 16192, current: 20000, prior: 20000 - 16192 }] }, weekDelta: null, weekDeltaReason: 'young',
                weekAnchorDate: '2026-04-01', spark: [] },
              { id: 'r2', title: 'Older Track', releaseType: 'single', releaseDate: '2024-01-01',
                total: 20000, weekAbs: 4500, weekly: { perPlatform: [{ platform: 'spotify', abs: 4500, current: 20000, prior: 20000 - 4500 }] }, weekDelta: 900, weekDeltaReason: null,
                weekAnchorDate: '2026-04-01', spark: [] },
            ],
          }),
        },
      },
    },
  };
  try {
    const vm = await loadGrowthFamilyVM('acct-1');
    for (const win of GROWTH_WINDOWS) {
      const rows = vm.byWindow[win];
      assert.equal(rows.find((r) => r.id === 'r1').youngGuard, true);
      assert.equal(rows.find((r) => r.id === 'r2').youngGuard, false);
    }
  } finally {
    delete globalThis.window;
  }
});

test('S6 / growth.js: growthVM nulls a young row\'s pct even though lifetime/gained would compute a real one', async () => {
  const { growthVM } = await loadGrowth();
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r1', title: 'September', type: 'single', date: '2026-05-08',
        lifetime: 20000, gained: 16192, services: [{ platform: 'spotify', abs: 16192, current: 20000, prior: 20000 - 16192 }], youngGuard: true,
        anchorDate: '2026-04-01', spark: [1, 2, 3], isGroup: false, artworkUrl: null,
      }],
    },
  };
  const vm = growthVM(raw, GROWTH_PARAMS);
  assert.equal(vm.rows.length, 1, 'the row is still ranked — only the percent is withheld');
  const row = vm.rows[0];
  assert.equal(row.youngGuard, true);
  assert.equal(row.pct, null);
  assert.equal(row.gained, 16192, 'the absolute gain is untouched');
});

test('S6 / growth.js: growthVM leaves a non-young row\'s real pct alone (no false positives)', async () => {
  const { growthVM } = await loadGrowth();
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r2', title: 'Older Track', type: 'single', date: '2024-01-01',
        lifetime: 5000, gained: 4500, services: [{ platform: 'spotify', abs: 4500, current: 5000, prior: 5000 - 4500 }], youngGuard: false,
        anchorDate: '2026-04-01', spark: [], isGroup: false, artworkUrl: null,
      }],
    },
  };
  const vm = growthVM(raw, GROWTH_PARAMS);
  const row = vm.rows[0];
  assert.equal(row.youngGuard, false);
  assert.equal(row.pct, 900);
});

test('S6 / growth.js: growthVM never lets youngGuard override an ALREADY-null pct (zero/missing stays its own typed reason)', async () => {
  const { growthVM } = await loadGrowth();
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        // lifetime === prior (gained fully explains lifetime) => prior computes
        // to 0 => relPct returns null via the 'zero' reason, NOT the age guard.
        id: 'r3', title: 'Zero Prior', type: 'single', date: '2020-01-01',
        lifetime: 4500, gained: 4500, services: [{ platform: 'spotify', abs: 4500, current: 4500, prior: 4500 - 4500 }], youngGuard: true, // read model would never actually set this combo,
        // but the derivation must stay defensive: a pct that is ALREADY null for
        // a different typed reason is never relabeled as 'young'.
        anchorDate: '2026-04-01', spark: [], isGroup: false, artworkUrl: null,
      }],
    },
  };
  const vm = growthVM(raw, GROWTH_PARAMS);
  const row = vm.rows[0];
  assert.equal(row.pct, null);
  assert.equal(row.youngGuard, false, 'youngGuard requires a pct that WOULD have rendered');
});

test('S6 / growth.js: renderGrowthBody renders the typed note for a young release, never a percent', async () => {
  const { renderGrowthBody } = await loadGrowth();
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r1', title: 'September', type: 'single', date: '2026-05-08',
        lifetime: 20000, gained: 16192, services: [{ platform: 'spotify', abs: 16192, current: 20000, prior: 20000 - 16192 }], youngGuard: true,
        anchorDate: '2026-04-01', spark: [1, 2, 3], isGroup: false, artworkUrl: null,
      }],
    },
  };
  const vm = { families: { growth: raw } };
  const html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: {} });
  assert.match(html, /Released in window/); // 2026-09-30 1.6 W3 (B8): sentence case badge, pin updated deliberately
  assert.match(html, /\+16,192/, 'the absolute gain still renders');
  // Precise pattern for a RENDERED percent (badge()'s own literal glyph+sign
  // prefix), not a bare `\d%` scan — the popover key legitimately carries a
  // URL-encoded space ("90%20days") that would false-positive on that.
  assert.doesNotMatch(html, /▲ \+[\d.]+%/, 'no percent badge renders for the guarded row');
  assert.doesNotMatch(html, /lift on its prior total/, 'the subline % clause is replaced, not appended to');
});

test('S6 / B-2: the ▲▲ amplified badge glyph is gone from growth.js entirely', async () => {
  const src = fs.readFileSync(
    path.resolve(ROOT, 'renderer', 'social', 'screens', 'explore', 'families', 'growth.js'), 'utf8',
  );
  assert.equal(src.includes('▲▲'), false, 'no stacked/double-arrow idiom remains');
  assert.equal(src.includes('surge'), false, 'the amplified tone tier is removed, not just re-skinned');
});

test('S6 / B-2: a large real percent (e.g. +500%) renders with the SAME single-▲ badge as a small one', async () => {
  const { renderGrowthBody } = await loadGrowth();
  const big = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r1', title: 'Big Grower', type: 'single', date: '2020-01-01',
        lifetime: 6000, gained: 5000, services: [{ platform: 'spotify', abs: 5000, current: 6000, prior: 6000 - 5000 }], youngGuard: false,
        anchorDate: '2026-04-01', spark: [], isGroup: false, artworkUrl: null,
      }],
    },
  };
  const vm = { families: { growth: big } };
  const html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: {} });
  assert.match(html, /xf-badge rise">▲ \+500%/);
  assert.doesNotMatch(html, /▲▲/);
  assert.doesNotMatch(html, /xf-badge surge/);
});

test('S6 / B-2: the CSS SOURCE partial carries no amplified .xf-badge.surge/.flat tone — one equal-weight .rise tone', () => {
  // renderer/social/styles.css is a BUILT bundle (scripts/build-css.mjs from
  // renderer/social/styles/*.css) that this unit does not rebuild (another
  // unit owns css:build this wave) — so this pins the real SOURCE partial,
  // not the bundle, which stays stale until the next css:build run.
  const css = fs.readFileSync(
    path.resolve(ROOT, 'renderer', 'social', 'styles', '22-explore-fam.css'), 'utf8',
  );
  assert.equal(/\.xf-badge\.surge\s*\{/.test(css), false);
  assert.equal(/\.xf-badge\.flat\s*\{/.test(css), false);
  assert.match(css, /\.xf-badge\.rise\s*\{/);
  const riseRule = css.match(/\.xf-badge\.rise\s*\{[^}]*\}/)[0];
  assert.equal(/font-weight/.test(riseRule), false, 'no weight bump on the one remaining grown tone');
});
