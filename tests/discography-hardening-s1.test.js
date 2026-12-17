'use strict';

// S1 hardening Wave 2 — discography read-model honesty (B11).
//   HARD-011: 'listeners' / 'avgDailyListeners' / 'radioSpins' signals from
//             payload.signals are surfaced (were dropped by the SIGNAL_META allowlist).
//   HARD-035: Pandora demographics capability = false → pandora listed in
//             availability.demographics.missing (honest 'not provided').
//   HARD-048: a manual album group keyed 'group:<title>' never renders as a flat
//             song row beside the identically-titled 'title:<title>' song.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'discography-harden-s1-'));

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
const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `disco-harden-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000a1';
const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedRelease(db, id, accountId, title, canonicalKey, releaseDate) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseDate, canonicalKey, NOW, NOW);
}

function seedPoint(db, releaseId, platformKey, capturedAt, streams, payload) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', ?)
  `).run(releaseId, platformKey, capturedAt, streams, JSON.stringify(payload || {}));
}

// HARD-011 ------------------------------------------------------------------
test("HARD-011: payload.signals.listeners surfaces a 'Listeners' signal (Apple extension rows)", () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Track', `title:${R1}`, '2026-04-01');
  // Apple passive-capture row: per-track unique listeners under payload.signals.
  seedPoint(db, R1, 'apple', '2026-04-10T00:00:00.000Z', 5000, { signals: { listeners: 1234 } });

  const detail = loadReleaseDetail(A1, R1);
  const apple = detail.signals.find((s) => s.platformKey === 'apple');
  assert.ok(apple, 'apple signal group present');
  const listeners = apple.metrics.find((m) => m.key === 'listeners');
  assert.ok(listeners, "a 'listeners' metric is surfaced (not dropped by the allowlist)");
  assert.equal(listeners.label, 'Listeners');
  assert.equal(listeners.value, 1234);
  closeDatabase();
});

test("HARD-011: payload.signals.radioSpins / avgDailyListeners surface (Apple CSV rows)", () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Track', `title:${R1}`, '2026-04-01');
  // CSV import now writes these camelCase keys under payload.signals (matching the
  // read path). They must surface, not be dropped.
  seedPoint(db, R1, 'apple', '2026-04-10T00:00:00.000Z', 5000, {
    signals: { radioSpins: 42, avgDailyListeners: 88 },
  });

  const detail = loadReleaseDetail(A1, R1);
  const apple = detail.signals.find((s) => s.platformKey === 'apple');
  assert.ok(apple, 'apple signal group present');
  const spins = apple.metrics.find((m) => m.key === 'radioSpins');
  const adl = apple.metrics.find((m) => m.key === 'avgDailyListeners');
  assert.ok(spins, "'radioSpins' surfaced");
  assert.equal(spins.value, 42);
  assert.ok(adl, "'avgDailyListeners' surfaced");
  assert.equal(adl.label, 'Avg daily listeners');
  assert.equal(adl.value, 88);
  closeDatabase();
});

// HARD-035 ------------------------------------------------------------------
test("HARD-035: pandora is listed in availability.demographics.missing (no demographics provided)", () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Pandora Only', `title:${R1}`, '2026-04-01');
  seedPoint(db, R1, 'pandora', '2026-04-10T00:00:00.000Z', 3000, {});

  const detail = loadReleaseDetail(A1, R1);
  assert.ok(detail.availability.demographics.missing.includes('pandora'),
    'pandora declared demographics-missing so the UI honestly discloses "not provided"');
  assert.ok(!detail.availability.demographics.provided.includes('pandora'),
    'pandora NOT claimed as a demographics provider');
  closeDatabase();
});

// HARD-048 ------------------------------------------------------------------
test("HARD-048: a 'group:'-keyed album does not duplicate the identically-titled song in the flat list", () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  // The song 'Mercy' (title:-keyed) plus another member so the album has content.
  const MERCY = 'mmmmmmmm-0000-0000-0000-00000000cccc';
  const OTHER = 'mmmmmmmm-0000-0000-0000-00000000dddd';
  seedRelease(db, MERCY, A1, 'Mercy', 'title:mercy', '2026-03-01');
  seedRelease(db, OTHER, A1, 'B-Side', 'title:b-side', '2026-03-02');
  seedPoint(db, MERCY, 'spotify', '2026-03-10T00:00:00.000Z', 1000, {});
  seedPoint(db, OTHER, 'spotify', '2026-03-10T00:00:00.000Z', 500, {});

  // Create a manual album group also named 'Mercy' (canonical_key 'group:mercy').
  // Members are the two songs above; the song 'Mercy' is one of them.
  const g = createReleaseGroup({
    accountId: A1, title: 'Mercy', releaseType: 'album', memberReleaseIds: [MERCY, OTHER],
  });
  assert.ok(g && g.id, 'group created');

  const result = loadDiscography(A1);
  const mercyRows = result.releases.filter(
    (r) => r.title.toLowerCase().trim() === 'mercy'
  );
  assert.equal(mercyRows.length, 1, "exactly one top-level 'Mercy' row (no group/song duplicate)");
  assert.equal(mercyRows[0].id, g.id, 'the surviving row is the group container');
  assert.equal(mercyRows[0].isGroup, true, 'row is marked isGroup');
  closeDatabase();
});

test("HARD-048: an untagged 'group:'-keyed row is kept out of the flat list and the song count", () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  // A real song 'Mercy' and a legacy 'group:'-keyed container with the SAME title
  // whose payload-tag was lost (grouping marker absent). The container has no
  // metric points. It must NOT render as a flat duplicate song row, and must not
  // inflate the Releases (song) count.
  const SONG = 'ssssssss-0000-0000-0000-000000000001';
  const CONTAINER = 'gggggggg-0000-0000-0000-000000000001';
  seedRelease(db, SONG, A1, 'Mercy', 'title:mercy', '2026-03-01');
  seedRelease(db, CONTAINER, A1, 'Mercy', 'group:mercy', '2026-03-01'); // payload '{}' = untagged
  seedPoint(db, SONG, 'spotify', '2026-03-10T00:00:00.000Z', 1000, {});

  const result = loadDiscography(A1);
  const mercyRows = result.releases.filter((r) => r.title.toLowerCase().trim() === 'mercy');
  assert.equal(mercyRows.length, 1, 'only the real song row survives, not the group container');
  assert.equal(mercyRows[0].id, SONG, 'the surviving row is the song');

  const releasesCard = result.summary.find((s) => s.label === 'Releases');
  assert.equal(releasesCard.value, 1, 'group container excluded from the honest song count');
  closeDatabase();
});
