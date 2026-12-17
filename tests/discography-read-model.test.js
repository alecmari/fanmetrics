'use strict';

// Discography read model (3.5 rewrite, Stage 3a). Exercises the
// snapshot-differencing weekly delta, per-platform Total = latest captured
// value, honest empty states, and sorted sourceMix. Streaming is ARTIST-LEVEL —
// no persona scoping is involved here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'discography-read-model-'));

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
const { loadDiscography, loadReleaseDetail, loadStreamsByService, _monotonicizeStreams } = require('../electron/v2/read-models/discography-read-model');
const { setReleaseArtwork } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `disco-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();

function seedAccount(db, id, name, opts = {}) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, opts.archivedAt || null, NOW, NOW);
}

function seedRelease(db, id, accountId, title, releaseType, releaseDate) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseType, releaseDate, `title:${id}`, NOW, NOW);
}

function seedPoint(db, releaseId, platformKey, capturedAt, streams, opts = {}) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, saves, playlist_adds, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(releaseId, platformKey, capturedAt, streams,
    opts.saves ?? null, opts.playlists ?? null, opts.source ?? 'imported');
}

const A1 = 'aaaaaaaa-0000-0000-0000-0000000000d1';

// ---------------------------------------------------------------------------

test('discography: no releases returns honest empty (zeroed summary, empty arrays)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const result = loadDiscography(A1);
  assert.deepStrictEqual(result.releases, []);
  assert.deepStrictEqual(result.sourceMix, []);
  // Summary still reports a truthful zeroed catalog (no fabricated deltas).
  const catalog = result.summary.find(s => s.label === 'Catalog streams');
  assert.strictEqual(catalog.value, 0);
  assert.strictEqual(catalog.delta, null);
  const releases = result.summary.find(s => s.label === 'Releases');
  assert.strictEqual(releases.value, 0);
  closeDatabase();
});

test('discography: missing / archived account returns frozen-empty spread', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Archived', { archivedAt: NOW });

  const missing = loadDiscography('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.deepStrictEqual(missing.releases, []);
  assert.deepStrictEqual(missing.sourceMix, []);
  const archived = loadDiscography(A1);
  assert.deepStrictEqual(archived.releases, []);
  closeDatabase();
});

test('discography: one snapshot ⇒ weekDelta null (no fabricated 0), total = that value', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';
  seedRelease(db, R1, A1, 'Single One', 'single', '2026-04-01');
  // Exactly one capture instant.
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 5000);

  const result = loadDiscography(A1);
  assert.strictEqual(result.releases.length, 1);
  const rel = result.releases[0];
  assert.strictEqual(rel.total, 5000, 'per-platform Total = the single captured value');
  assert.strictEqual(rel.combinedGain.pct, null, 'a single capture must NOT fabricate a 0% delta');
  closeDatabase();
});

test('discography: two snapshots ≥7d apart ⇒ correct weekly delta + Total = latest', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';
  seedRelease(db, R1, A1, 'Big Single', 'single', '2026-03-01');
  // Prior capture 8 days before the latest; latest is the per-platform Total.
  // 2026-09-24 optimize-16 U26: the young guard also needs EVIDENCE — a capture reaching back to the prior window's start (anchor − 2·window) — so this percent-renders fixture observes one earlier point.
  seedPoint(db, R1, 'spotify', '2026-03-26T00:00:00.000Z', 900);
  seedPoint(db, R1, 'spotify', '2026-04-02T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 1500);

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.strictEqual(rel.total, 1500, 'Total = latest captured value, not a sum across captures');
  // pct = round((1500-1000)/1000 * 1000) / 10 = 50.0 — IDENTICAL trends/dashboard formula.
  assert.strictEqual(rel.combinedGain.pct, 50);

  // Detail view exposes the same Total + per-platform table.
  const detail = loadReleaseDetail(A1, R1);
  assert.strictEqual(detail.total.total, 1500);
  const spotifyRow = detail.table.find(r => r.platformKey === 'spotify');
  assert.strictEqual(spotifyRow.total, 1500);
  assert.strictEqual(spotifyRow.week, 500, 'per-platform weekly abs gain = 1500 - 1000');
  closeDatabase();
});

test('discography: a prior capture < 7 days earlier is NOT a valid weekly anchor ⇒ null', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';
  seedRelease(db, R1, A1, 'Recent', 'single', '2026-04-01');
  // Only 3 days apart — no capture is >= 7 days before the latest.
  seedPoint(db, R1, 'spotify', '2026-04-07T00:00:00.000Z', 800);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 900);

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.strictEqual(rel.total, 900);
  assert.strictEqual(rel.combinedGain.pct, null, 'no capture >=7d earlier ⇒ honest null, not a fake delta');
  closeDatabase();
});

test('discography: sourceMix folds latest per-platform totals and is sorted desc by total', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';
  seedRelease(db, R1, A1, 'Multi-Platform', 'album', '2026-03-15');
  // Three platforms; the Total per platform is its latest captured value.
  seedPoint(db, R1, 'spotify', '2026-04-01T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 4000);
  seedPoint(db, R1, 'applemusic', '2026-04-10T00:00:00.000Z', 2000);
  seedPoint(db, R1, 'amazon',  '2026-04-10T00:00:00.000Z', 500);

  const result = loadDiscography(A1);
  const mix = result.sourceMix;
  assert.strictEqual(mix.length, 3);
  // Sorted by total desc: spotify(4000) > apple(2000) > amazon(500).
  assert.deepStrictEqual(mix.map(m => m.platformKey), ['spotify', 'applemusic', 'amazon']);
  assert.strictEqual(mix[0].total, 4000, 'spotify Total = its latest captured value (4000)');
  assert.strictEqual(mix[1].total, 2000);
  assert.strictEqual(mix[2].total, 500);
  // The release's own sources list is stable + sorted alphabetically.
  assert.deepStrictEqual(result.releases[0].sources, ['amazon', 'applemusic', 'spotify']);
  closeDatabase();
});

test('discography: releases ordered by release_date DESC, NULL dates last', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, 'rrrrrrrr-0000-0000-0000-00000000000a', A1, 'Older',  'single', '2026-01-01');
  seedRelease(db, 'rrrrrrrr-0000-0000-0000-00000000000b', A1, 'Newer',  'single', '2026-05-01');
  seedRelease(db, 'rrrrrrrr-0000-0000-0000-00000000000c', A1, 'Undated', 'single', null);

  const result = loadDiscography(A1);
  assert.deepStrictEqual(result.releases.map(r => r.title), ['Newer', 'Older', 'Undated']);
  closeDatabase();
});

test('discography: release with no metric points ⇒ detail returns metadata + honest empty body', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';
  seedRelease(db, R1, A1, 'No Data Yet', 'ep', '2026-04-20');

  const detail = loadReleaseDetail(A1, R1);
  assert.strictEqual(detail.id, R1);
  assert.strictEqual(detail.title, 'No Data Yet');
  assert.strictEqual(detail.releaseType, 'ep');
  assert.deepStrictEqual(detail.table, []);
  assert.deepStrictEqual(detail.history, []);
  assert.deepStrictEqual(detail.chart.series, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Catalog-level weekly delta correctness (S0 re-audit BLOCKER fix):
// the catalog delta must sum CURRENT and PRIOR over the SAME release set —
// only releases with a valid 7-day prior contribute. A release with no prior
// must NOT dump its entire lifetime total into the weekly gain.
// ---------------------------------------------------------------------------

test('discography: catalog delta only counts releases with a valid prior (no over-attribution)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000a1'; // has a valid 7-day prior
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000a2'; // single capture, NO prior
  seedRelease(db, R1, A1, 'With Prior', 'single', '2026-03-01');
  seedRelease(db, R2, A1, 'No Prior', 'single', '2026-04-15');
  // R1: 1000 -> 1500 (≥7d apart) → contributes abs +500
  seedPoint(db, R1, 'spotify', '2026-04-02T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 1500);
  // R2: a single large capture, no prior anchor → contributes 0 to the delta.
  seedPoint(db, R2, 'spotify', '2026-04-10T00:00:00.000Z', 99999);

  const result = loadDiscography(A1);
  const catalog = result.summary.find(s => s.label === 'Catalog streams');
  // value = all-release sum = 1500 + 99999 = 101499
  assert.strictEqual(catalog.value, 101499, 'catalog value is the all-release total');
  // delta = ONLY R1's weekly gain (+500), NOT 101499 - 1000 = 100499 (the bug).
  assert.strictEqual(catalog.delta, 500, 'catalog weekly delta = sum of per-release gains, no over-attribution');
  // numbers-17 U2 (critic r1): ONE percent definition on every streams card —
  // deltaPct = combinedGain.pct = gain / the measured lanes' prior lifetime
  // (like-for-like, 500/1000 = 50%), the same as a release or album card. The
  // card states its coverage ("1 of 2 tracks") beside it.
  assert.strictEqual(catalog.deltaPct, catalog.combinedGain.pct, 'catalog pct = combinedGain.pct');
  assert.strictEqual(catalog.deltaPct, 50, 'gain / measured prior lifetime');
  assert.deepEqual(catalog.combinedGain.tracks.measured, 1);
  closeDatabase();
});

test('discography: catalog delta null when NO release has a valid prior (single-snapshot catalog)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000b1';
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000b2';
  seedRelease(db, R1, A1, 'One', 'single', '2026-04-01');
  seedRelease(db, R2, A1, 'Two', 'single', '2026-04-02');
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 5000);
  seedPoint(db, R2, 'spotify', '2026-04-10T00:00:00.000Z', 3000);

  const result = loadDiscography(A1);
  const catalog = result.summary.find(s => s.label === 'Catalog streams');
  assert.strictEqual(catalog.value, 8000, 'value still sums both releases');
  assert.strictEqual(catalog.delta, null, 'no fabricated catalog delta when no release has a prior');
  assert.strictEqual(catalog.deltaPct, null, 'no fabricated catalog pct');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Cover artwork surfacing (payload_json.artworkUrl) + manual upload write-model
// ---------------------------------------------------------------------------

function seedReleaseWithPayload(db, id, accountId, title, payloadObj) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-04-01', ?, ?, ?, ?)
  `).run(id, accountId, title, `title:${id}`, JSON.stringify(payloadObj), NOW, NOW);
}

test('discography: artworkUrl from payload_json is surfaced on the list + null when absent', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const RA = 'rrrrrrrr-0000-0000-0000-00000000ar01';
  const RB = 'rrrrrrrr-0000-0000-0000-00000000ar02';
  seedReleaseWithPayload(db, RA, A1, 'Has Cover', { artworkUrl: 'https://cdn.example/cover.jpg' });
  seedRelease(db, RB, A1, 'No Cover', 'single', '2026-04-02'); // payload '{}'
  seedPoint(db, RA, 'applemusic', '2026-04-10T00:00:00.000Z', 100);
  seedPoint(db, RB, 'applemusic', '2026-04-10T00:00:00.000Z', 100);

  const result = loadDiscography(A1);
  const a = result.releases.find(r => r.title === 'Has Cover');
  const b = result.releases.find(r => r.title === 'No Cover');
  assert.strictEqual(a.artworkUrl, 'https://cdn.example/cover.jpg');
  assert.strictEqual(b.artworkUrl, null, 'no artwork → null (renderer shows initials)');
  closeDatabase();
});

test('release detail: artworkUrl surfaced from payload_json (even with no metric points)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R = 'rrrrrrrr-0000-0000-0000-00000000ar03';
  seedReleaseWithPayload(db, R, A1, 'Cover Only', { artworkUrl: 'data:image/png;base64,AAAA' });

  const detail = loadReleaseDetail(A1, R);
  assert.strictEqual(detail.artworkUrl, 'data:image/png;base64,AAAA');
  closeDatabase();
});

test('setReleaseArtwork: sets, preserves other payload keys, and clears', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R = 'rrrrrrrr-0000-0000-0000-00000000ar04';
  // Pre-existing payload data that must survive an artwork write.
  seedReleaseWithPayload(db, R, A1, 'Keeper', { source: 'imported', radio_spins: 7 });

  // Set a cover.
  const set = setReleaseArtwork({ accountId: A1, releaseId: R, artworkUrl: 'data:image/jpeg;base64,ZZ' });
  assert.ok(set && set.ok);
  let detail = loadReleaseDetail(A1, R);
  assert.strictEqual(detail.artworkUrl, 'data:image/jpeg;base64,ZZ');
  // Other payload keys preserved.
  const row1 = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(R);
  const p1 = JSON.parse(row1.payload_json);
  assert.strictEqual(p1.radio_spins, 7, 'unrelated payload keys survive the artwork write');
  assert.strictEqual(p1.source, 'imported');

  // Clear it.
  setReleaseArtwork({ accountId: A1, releaseId: R, artworkUrl: null });
  detail = loadReleaseDetail(A1, R);
  assert.strictEqual(detail.artworkUrl, null, 'null artworkUrl removes the cover');
  const row2 = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(R);
  assert.strictEqual(JSON.parse(row2.payload_json).radio_spins, 7, 'clear still preserves other keys');
  closeDatabase();
});

test('setReleaseArtwork: wrong account cannot re-cover (account-scoped)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R = 'rrrrrrrr-0000-0000-0000-00000000ar05';
  seedReleaseWithPayload(db, R, A1, 'Owned', {});
  const res = setReleaseArtwork({ accountId: 'someone-else', releaseId: R, artworkUrl: 'data:image/png;base64,QQ' });
  assert.strictEqual(res, null, 'returns null when the release is not owned by the account');
  closeDatabase();
});

// ── loadStreamsByService — artist-level streams-by-service for Trends ────────

test('streams-by-service: missing / archived account returns frozen-empty spread', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Archived', { archivedAt: NOW });
  const missing = loadStreamsByService('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.strictEqual(missing.artist, null);
  assert.deepStrictEqual(missing.platforms, []);
  const archived = loadStreamsByService(A1);
  assert.strictEqual(archived.artist, null);
  assert.deepStrictEqual(archived.platforms, []);
  closeDatabase();
});

test('streams-by-service: no release points returns artist with empty platforms', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const out = loadStreamsByService(A1);
  assert.strictEqual(out.artist.id, A1);
  assert.deepStrictEqual(out.platforms, []);
  closeDatabase();
});

test('streams-by-service: per-service catalog total = sum of releases, carried forward', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000s1';
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000s2';
  seedRelease(db, R1, A1, 'Single One', 'single', '2026-03-01');
  seedRelease(db, R2, A1, 'Single Two', 'single', '2026-03-15');
  // Day 1: both releases captured on Spotify.
  seedPoint(db, R1, 'spotify', '2026-04-01T00:00:00.000Z', 1000);
  seedPoint(db, R2, 'spotify', '2026-04-01T00:00:00.000Z', 500);
  // Day 2: only R1 refreshed — R2's prior value must carry forward into the total.
  seedPoint(db, R1, 'spotify', '2026-04-08T00:00:00.000Z', 1400);

  const out = loadStreamsByService(A1);
  assert.strictEqual(out.platforms.length, 1);
  const spotify = out.platforms[0];
  assert.strictEqual(spotify.platformKey, 'spotify');
  // One point per DAY; value = catalog total across releases (carry-forward).
  assert.deepStrictEqual(spotify.points.map((p) => p.date), ['2026-04-01', '2026-04-08']);
  assert.deepStrictEqual(spotify.points.map((p) => p.value), [1500, 1900]); // 1000+500, then 1400+500
  assert.strictEqual(spotify.currentValue, 1900);
  assert.strictEqual(spotify.firstValue, 1500);
  // pct = round((1900-1500)/1500*1000)/10 = 26.7 — identical formula.
  assert.strictEqual(spotify.changePct, 26.7);
  closeDatabase();
});

test('streams-by-service: each service is its own series, ordered largest current first', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000s3';
  seedRelease(db, R1, A1, 'Multi', 'single', '2026-03-01');
  seedPoint(db, R1, 'spotify', '2026-04-01T00:00:00.000Z', 9000);
  seedPoint(db, R1, 'applemusic', '2026-04-01T00:00:00.000Z', 3000);
  seedPoint(db, R1, 'pandora', '2026-04-01T00:00:00.000Z', 1000);

  const out = loadStreamsByService(A1);
  assert.deepStrictEqual(out.platforms.map((p) => p.platformKey), ['spotify', 'applemusic', 'pandora']);
  closeDatabase();
});

test('streams-by-service: one artist can never read another artist’s streams', () => {
  freshDb();
  const db = getDb();
  const A2 = 'aaaaaaaa-0000-0000-0000-0000000000d2';
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000s9';
  seedRelease(db, R2, A2, 'Other Single', 'single', '2026-03-01');
  seedPoint(db, R2, 'spotify', '2026-04-01T00:00:00.000Z', 5000);

  const out = loadStreamsByService(A1);
  assert.deepStrictEqual(out.platforms, [], 'A1 sees none of A2’s release streams');
  closeDatabase();
});

// ── MUS-30: tracking-start exclusion — onboarding a release is never growth ──

test('streams-by-service: a release entering tracking mid-series is NOT counted as catalog growth (MUS-30)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000mus30a';
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000mus30b';
  seedRelease(db, R1, A1, 'Old Single', 'single', '2026-01-01');
  seedRelease(db, R2, A1, 'New Single', 'single', '2026-05-01');

  // R1 is tracked from day 1 and genuinely grows 1000 -> 1100 (+10%).
  seedPoint(db, R1, 'spotify', '2026-04-01T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-04-08T00:00:00.000Z', 1100);
  // R2 gets its FIRST capture on day 2, already at a big cumulative total —
  // that is R2 ENTERING TRACKING, not the catalog growing organically.
  seedPoint(db, R2, 'spotify', '2026-04-08T00:00:00.000Z', 50000);

  const out = loadStreamsByService(A1);
  const spotify = out.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(spotify, 'spotify series present');
  // currentValue/firstValue are real, un-fabricated totals: 1000 then 1100+50000.
  assert.strictEqual(spotify.firstValue, 1000);
  assert.strictEqual(spotify.currentValue, 51100);
  // changePct must reflect ONLY R1's organic growth (1000 -> 1100 = +10%),
  // never R2's 50,000-stream tracking-start step read as +5,000% growth.
  assert.strictEqual(spotify.changePct, 10, 'changePct excludes the tracking-start release entirely');
  // The tracking-start release is disclosed, not silently folded in.
  assert.strictEqual(spotify.trackingStarted.length, 1);
  assert.strictEqual(spotify.trackingStarted[0].releaseId, R2);
  assert.strictEqual(spotify.trackingStarted[0].baseline, 50000);
  closeDatabase();
});

test('streams-by-service: every release already tracked at day 1 leaves trackingStarted empty and changePct unchanged (regression)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000mus30c';
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000mus30d';
  seedRelease(db, R1, A1, 'Single One', 'single', '2026-03-01');
  seedRelease(db, R2, A1, 'Single Two', 'single', '2026-03-15');
  seedPoint(db, R1, 'spotify', '2026-04-01T00:00:00.000Z', 1000);
  seedPoint(db, R2, 'spotify', '2026-04-01T00:00:00.000Z', 500);
  seedPoint(db, R1, 'spotify', '2026-04-08T00:00:00.000Z', 1400);

  const out = loadStreamsByService(A1);
  const spotify = out.platforms.find((p) => p.platformKey === 'spotify');
  assert.deepStrictEqual(spotify.trackingStarted, [], 'no release started tracking after day 1');
  // Same math as the pre-existing "carried forward" test above: (1900-1500)/1500 = 26.7%.
  assert.strictEqual(spotify.changePct, 26.7);
  closeDatabase();
});

// ── Cumulative-monotonic invariant: streams can never go negative ────────────

test('discography: a bad latest capture (streams drop) never yields a negative weekly delta', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000m1';
  seedRelease(db, R1, A1, 'Monotonic Single', 'single', '2026-03-01');
  // Healthy weekly growth, then a partial/bad scrape that reports FEWER streams.
  seedPoint(db, R1, 'spotify', '2026-05-18T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-05-25T00:00:00.000Z', 1100);
  seedPoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 1200);
  seedPoint(db, R1, 'spotify', '2026-06-02T00:00:00.000Z', 600); // bad partial scrape

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.strictEqual(rel.total, 1200, 'Total is the peak cumulative value, not the dipped reading');
  assert.ok(rel.combinedGain.pct >= 0, `weekly delta must not be negative (got ${rel.combinedGain.pct})`);
  // Sparkline is monotonic non-decreasing (no end-of-line dive).
  for (let i = 1; i < rel.spark.length; i++) {
    assert.ok(rel.spark[i] >= rel.spark[i - 1], 'catalog sparkline never decreases');
  }
  closeDatabase();
});

test('discography: a multi-source disagreement (CSV high, scrape low) keeps the higher cumulative', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000m2';
  seedRelease(db, R1, A1, 'Two Source Single', 'single', '2026-03-01');
  // Spotify CSV import (higher) then a live scrape the next day (lower) — the
  // read model must not let the lower scrape clobber the imported total.
  seedPoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 19984, { source: 'imported' });
  seedPoint(db, R1, 'spotify', '2026-06-02T00:00:00.000Z', 12586, { source: 'scraped' });
  const result = loadDiscography(A1);
  assert.strictEqual(result.releases[0].total, 19984, 'keeps the higher (imported) cumulative total');
  closeDatabase();
});

test('streams-by-service: a per-release stream drop never makes a service total go negative', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000m3';
  seedRelease(db, R1, A1, 'SBS Single', 'single', '2026-03-01');
  seedPoint(db, R1, 'spotify', '2026-05-25T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 1200);
  seedPoint(db, R1, 'spotify', '2026-06-02T00:00:00.000Z', 600); // bad scrape

  const out = loadStreamsByService(A1);
  const spotify = out.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(spotify, 'spotify series present');
  assert.strictEqual(spotify.currentValue, 1200, 'current = peak, not the dipped reading');
  assert.ok(spotify.changePct >= 0, `service weekly % must not be negative (got ${spotify.changePct})`);
  for (let i = 1; i < spotify.points.length; i++) {
    assert.ok(spotify.points[i].value >= spotify.points[i - 1].value, 'service series never decreases');
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// "↑ fastest" badge — W-5 fix: the read model must emit a `fastest` flag so the
// view can render the badge without re-ranking releases client-side.
// ---------------------------------------------------------------------------

test('discography fastest flag: exactly ONE release is flagged — the one with the largest positive weekly gain', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000f1'; // gain +500 (1000→1500)
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000f2'; // gain +200 (800→1000)
  const R3 = 'rrrrrrrr-0000-0000-0000-0000000000f3'; // single capture — no valid prior, no fastest
  seedRelease(db, R1, A1, 'High Gain', 'single', '2026-03-01');
  seedRelease(db, R2, A1, 'Low Gain', 'single', '2026-03-15');
  seedRelease(db, R3, A1, 'No Prior', 'single', '2026-04-20');
  // R1: 8 days apart, gain = 500.
  seedPoint(db, R1, 'spotify', '2026-04-02T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 1500);
  // R2: 8 days apart, gain = 200.
  seedPoint(db, R2, 'spotify', '2026-04-02T00:00:00.000Z', 800);
  seedPoint(db, R2, 'spotify', '2026-04-10T00:00:00.000Z', 1000);
  // R3: single capture — no weekly delta, must NOT be flagged.
  seedPoint(db, R3, 'spotify', '2026-04-10T00:00:00.000Z', 50000);

  const result = loadDiscography(A1);
  const flagged = result.releases.filter(r => r.fastest === true);
  assert.strictEqual(flagged.length, 1, 'exactly ONE release is flagged as fastest');
  assert.strictEqual(flagged[0].id, R1, 'R1 (gain +500) wins over R2 (gain +200)');
  // The other two must be explicitly false (not missing/undefined).
  const notFlagged = result.releases.filter(r => r.id !== R1);
  for (const r of notFlagged) {
    assert.strictEqual(r.fastest, false, `release ${r.id} must have fastest=false, not undefined`);
  }
  closeDatabase();
});

test('discography fastest flag: when no release has a positive multi-capture gain, NO release is flagged', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000f4'; // single capture only
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000f5'; // two captures < 7d apart (no valid prior)
  seedRelease(db, R1, A1, 'Single Snap', 'single', '2026-03-01');
  seedRelease(db, R2, A1, 'Too Close', 'single', '2026-03-15');
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 5000);
  // R2 captures are only 3 days apart — no valid 7-day prior.
  seedPoint(db, R2, 'spotify', '2026-04-07T00:00:00.000Z', 800);
  seedPoint(db, R2, 'spotify', '2026-04-10T00:00:00.000Z', 900);

  const result = loadDiscography(A1);
  const flagged = result.releases.filter(r => r.fastest === true);
  assert.strictEqual(flagged.length, 0, 'no release is flagged when no positive multi-capture gain exists');
  for (const r of result.releases) {
    assert.strictEqual(r.fastest, false, `release ${r.id} must have fastest=false`);
  }
  closeDatabase();
});

test('discography fastest flag: a release whose weekAbs is zero or negative is NOT flagged', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  // R1: flat (same value at two >=7d-apart captures, gain=0).
  // R2: also flat. Neither should win "fastest".
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000000f6';
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000000f7';
  seedRelease(db, R1, A1, 'Flat', 'single', '2026-03-01');
  seedRelease(db, R2, A1, 'Also Flat', 'single', '2026-03-10');
  // Flat: both captures have the same stream count so weekAbs = 0.
  seedPoint(db, R1, 'spotify', '2026-04-02T00:00:00.000Z', 3000);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 3000);
  seedPoint(db, R2, 'spotify', '2026-04-02T00:00:00.000Z', 2000);
  seedPoint(db, R2, 'spotify', '2026-04-10T00:00:00.000Z', 2000);

  const result = loadDiscography(A1);
  const flagged = result.releases.filter(r => r.fastest === true);
  assert.strictEqual(flagged.length, 0, 'zero-gain releases are NOT flagged as fastest');
  closeDatabase();
});

// ─────────────────────────────────────────────────────────────────────────────
// WU-B6: latestSources — per-platform source provenance in releases[] list.
// release_metric_points.source ('imported'|'api'|'manual'|'passive').
// ─────────────────────────────────────────────────────────────────────────────

test('discography: latestSources returns per-platform source from release_metric_points', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000ls1';
  seedRelease(db, R1, A1, 'Prov Test', 'single', '2026-03-01');

  // Insert two platform points with different sources.
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 5000, { source: 'imported' });
  seedPoint(db, R1, 'applemusic', '2026-04-10T00:00:00.000Z', 2000, { source: 'api' });

  const result = loadDiscography(A1);
  assert.strictEqual(result.releases.length, 1, 'one release returned');
  const rel = result.releases[0];

  assert.ok(rel.latestSources && typeof rel.latestSources === 'object',
    'latestSources is an object');
  assert.strictEqual(rel.latestSources['spotify'], 'imported',
    'spotify source is imported');
  assert.strictEqual(rel.latestSources['applemusic'], 'api',
    'apple source is api');
  closeDatabase();
});

test('discography: latestSources contains null for a platform where source is absent', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000ls2';
  seedRelease(db, R1, A1, 'No Source', 'single', '2026-03-01');

  // Seed without a source (the helper defaults to 'imported', so test null explicitly).
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, NULL, '{}')
  `).run(R1, 'pandora', '2026-04-10T00:00:00.000Z', 1000);

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.strictEqual(rel.latestSources['pandora'], null,
    'NULL source in DB returns null in latestSources');
  closeDatabase();
});

test('discography: release with no metric points has empty latestSources', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000ls3';
  seedRelease(db, R1, A1, 'Empty Release', 'single', '2026-03-01');
  // No metric points inserted.

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.ok(rel.latestSources && typeof rel.latestSources === 'object',
    'latestSources is an object even with no metric points');
  assert.strictEqual(Object.keys(rel.latestSources).length, 0,
    'latestSources is empty when no metric points');
  closeDatabase();
});

test('discography: loadReleaseDetail table rows already carry source per platform', () => {
  // Verify that the detail view's table[] rows carry `source` (WU-B6, also
  // covered by existing tests; this explicitly asserts the source field contract).
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000ls4';
  seedRelease(db, R1, A1, 'Detail Source', 'single', '2026-03-01');

  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 8000, { source: 'api' });

  const detail = loadReleaseDetail(A1, R1);
  const spotifyRow = detail.table.find(r => r.platformKey === 'spotify');
  assert.ok(spotifyRow, 'spotify row in detail table');
  assert.strictEqual(spotifyRow.source, 'api',
    'loadReleaseDetail table rows carry source from release_metric_points');
  closeDatabase();
});

// ── MUS-37: table row `source` must describe the SAME row `total` anchors on ─

test('discography: a trailing windowed-only capture keeps total AND source anchored on the same (earlier, real) row (MUS-37)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000mus37a';
  seedRelease(db, R1, A1, 'Windowed Tail', 'single', '2026-03-01');

  // Real cumulative reading, imported.
  seedPoint(db, R1, 'amazon', '2026-05-01T00:00:00.000Z', 9000, { source: 'imported' });
  // Trailing capture observed no lifetime cumulative figure (a 7-day-only
  // Amazon window) — honest NULL streams — but DID record its own source.
  seedPoint(db, R1, 'amazon', '2026-05-08T00:00:00.000Z', null, { source: 'passive' });

  const detail = loadReleaseDetail(A1, R1);
  const row = detail.table.find(r => r.platformKey === 'amazon');
  assert.ok(row, 'amazon row present');
  assert.strictEqual(row.total, 9000, 'total anchors on the last NON-NULL reading');
  assert.strictEqual(row.source, 'imported',
    'source describes the SAME anchor row total came from, not the literal-latest (null) capture');
  closeDatabase();
});

// ── MUS-38: no fabricated leading zero before a platform's first reading ─────

test('discography: chart series has NO fabricated leading zero before a platform’s first reading (MUS-38)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000mus38a';
  seedRelease(db, R1, A1, 'Late Platform', 'single', '2026-03-01');

  // Spotify captured from day 1; Apple Music only starts on day 3.
  seedPoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-06-08T00:00:00.000Z', 1100);
  seedPoint(db, R1, 'spotify', '2026-06-15T00:00:00.000Z', 1200);
  seedPoint(db, R1, 'applemusic', '2026-06-15T00:00:00.000Z', 300);

  const detail = loadReleaseDetail(A1, R1);
  const apple = detail.chart.series.find(s => s.platformKey === 'applemusic');
  assert.ok(apple, 'applemusic series present');
  assert.strictEqual(apple.points.length, 3, 'one point per capture instant across the release');
  // Before Apple's own first reading: null (absent), never a fabricated 0.
  assert.strictEqual(apple.points[0], null, 'no reading yet — must be null, not a fabricated 0');
  assert.strictEqual(apple.points[1], null, 'still no reading — must be null, not a fabricated 0');
  assert.strictEqual(apple.points[2], 300, 'the real first reading renders as itself');
  assert.deepStrictEqual(apple.measured, [false, false, true],
    'measured[] stays false until the real reading, index-aligned with points');
  closeDatabase();
});

test('discography: a platform captured from the first instant carries forward normally (measured=false = carried, not fabricated) — regression', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-0000000mus38b';
  seedRelease(db, R1, A1, 'Carried Forward', 'single', '2026-03-01');

  seedPoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 1000);
  // Day 2: only apple captured — spotify's PRIOR real value carries forward
  // (this is genuinely "carried forward", not "never yet measured").
  seedPoint(db, R1, 'applemusic', '2026-06-08T00:00:00.000Z', 500);

  const detail = loadReleaseDetail(A1, R1);
  const spotify = detail.chart.series.find(s => s.platformKey === 'spotify');
  assert.deepStrictEqual(spotify.points, [1000, 1000], 'spotify carries its real value forward on day 2');
  assert.deepStrictEqual(spotify.measured, [true, false]);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// FIX-5: summaryOnly option
// ---------------------------------------------------------------------------

test('discography: summaryOnly returns summary cards and omits releases + sourceMix (FIX-5)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Summary Only Artist');

  const R1 = 'rrrrrrrr-0000-0000-0000-sum000000001';
  const R2 = 'rrrrrrrr-0000-0000-0000-sum000000002';
  seedRelease(db, R1, A1, 'Big Track', 'single', '2026-01-01');
  seedRelease(db, R2, A1, 'Small Track', 'single', '2026-02-01');

  const now1 = '2026-05-20T00:00:00.000Z';
  const now2 = '2026-05-27T00:00:00.000Z';
  seedPoint(db, R1, 'spotify', now1, 50000);
  seedPoint(db, R1, 'spotify', now2, 51000);
  seedPoint(db, R2, 'spotify', now1, 5000);
  seedPoint(db, R2, 'spotify', now2, 5200);

  const full    = loadDiscography(A1);
  const summary = loadDiscography(A1, { summaryOnly: true });

  // summaryOnly: releases and sourceMix must be empty.
  assert.deepEqual(summary.releases, [], 'summaryOnly: releases is empty');
  assert.deepEqual(summary.sourceMix, [], 'summaryOnly: sourceMix is empty');

  // summaryOnly: summary cards must be present and carry the same values as the
  // full load — identical math path, just skipping the public-release assembly.
  assert.ok(Array.isArray(summary.summary) && summary.summary.length > 0,
    'summaryOnly: summary array is non-empty');

  const fullCatalog    = full.summary.find(c => c.label === 'Catalog streams');
  const summaryCatalog = summary.summary.find(c => c.label === 'Catalog streams');
  assert.ok(fullCatalog && summaryCatalog, 'Catalog streams card present in both paths');
  assert.strictEqual(summaryCatalog.value, fullCatalog.value,
    'summaryOnly Catalog streams value matches full load');

  const fullFastest    = full.summary.find(c => c.key === 'fastest');
  const summaryFastest = summary.summary.find(c => c.key === 'fastest');
  assert.ok(fullFastest && summaryFastest, 'Fastest this week card present in both paths');
  assert.strictEqual(summaryFastest.releaseId, fullFastest.releaseId,
    'summaryOnly Fastest this week releaseId matches full load');

  closeDatabase();
});

test('discography: summaryOnly=false (default) still returns full releases (FIX-5 default)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Full Load Artist');

  const R1 = 'rrrrrrrr-0000-0000-0000-ful000000001';
  seedRelease(db, R1, A1, 'Track A', 'single', '2026-01-01');
  seedPoint(db, R1, 'spotify', '2026-05-27T00:00:00.000Z', 1234);

  const result = loadDiscography(A1);
  assert.ok(result.releases.length > 0, 'Default load returns full releases array');
  assert.ok(result.sourceMix.length > 0, 'Default load returns sourceMix');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// P4-1: per-release platformTotals (Music catalog split bar: presence -> share)
// ---------------------------------------------------------------------------

test('discography: platformTotals carries per-platform {platformKey,total,capturedAt,provenance}, sorted by total desc', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000pt1';
  seedRelease(db, R1, A1, 'Multi-Platform Total', 'single', '2026-03-01');
  seedPoint(db, R1, 'spotify', '2026-04-01T00:00:00.000Z', 1000, { source: 'imported' });
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 4000, { source: 'api' });
  seedPoint(db, R1, 'applemusic', '2026-04-05T00:00:00.000Z', 2000, { source: 'imported' });

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.ok(Array.isArray(rel.platformTotals), 'platformTotals is an array');
  assert.strictEqual(rel.platformTotals.length, 2);
  // Sorted by total desc: spotify(4000) > apple(2000).
  assert.deepStrictEqual(rel.platformTotals.map((p) => p.platformKey), ['spotify', 'applemusic']);

  const spotify = rel.platformTotals.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(spotify.total, 4000, 'total = the LATEST captured value, not a sum across captures');
  assert.strictEqual(spotify.capturedAt, '2026-04-10T00:00:00.000Z', 'capturedAt is the anchor point\'s own instant');
  assert.strictEqual(spotify.provenance, 'api', 'provenance = the anchor point\'s source column');

  const apple = rel.platformTotals.find((p) => p.platformKey === 'applemusic');
  assert.strictEqual(apple.total, 2000);
  assert.strictEqual(apple.capturedAt, '2026-04-05T00:00:00.000Z');
  assert.strictEqual(apple.provenance, 'imported');

  // Same-base honesty: sum of per-platform totals must equal the release Total
  // (no double counting, no dropped platform).
  const sum = rel.platformTotals.reduce((s, p) => s + p.total, 0);
  assert.strictEqual(sum, rel.total, 'sum of platformTotals equals the release Total');
  closeDatabase();
});

test('discography: platformTotals never fabricates a 0/null row for a platform with only a null-streams capture', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000pt2';
  seedRelease(db, R1, A1, 'Null Reading', 'single', '2026-03-01');
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 3000, { source: 'imported' });
  // Amazon has ONLY a null-streams capture (an honest "no reading" 7-day-only
  // session) — must be OMITTED from platformTotals entirely, never a {total:0}
  // placeholder row (would misrepresent a windowed-only reading as "zero share").
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, 'amazon', '2026-04-10T00:00:00.000Z', NULL, 'api', '{}')
  `).run(R1);

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.strictEqual(rel.platformTotals.length, 1, 'amazon is omitted (null-streams-only), not zeroed');
  assert.deepStrictEqual(rel.platformTotals.map((p) => p.platformKey), ['spotify']);
  closeDatabase();
});

test('discography: a release with no metric points has platformTotals: [] (honest empty, not undefined)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000pt3';
  seedRelease(db, R1, A1, 'Empty Release', 'single', '2026-03-01');

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  assert.ok(Array.isArray(rel.platformTotals));
  assert.strictEqual(rel.platformTotals.length, 0);
  closeDatabase();
});

test('discography: platformTotals anchors on the last NON-NULL streams reading per platform (a trailing null session does not drop an earlier real total)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000pt4';
  seedRelease(db, R1, A1, 'Trailing Null', 'single', '2026-03-01');
  seedPoint(db, R1, 'amazon', '2026-04-01T00:00:00.000Z', 1200, { source: 'imported' });
  // Later capture has a null reading (windowed-only session) — the anchor must
  // stay on the earlier real value, not drop to null/undefined.
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, 'amazon', '2026-04-10T00:00:00.000Z', NULL, 'api', '{}')
  `).run(R1);

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  const amazon = rel.platformTotals.find((p) => p.platformKey === 'amazon');
  assert.ok(amazon, 'amazon still appears (it has a real earlier reading)');
  assert.strictEqual(amazon.total, 1200);
  assert.strictEqual(amazon.capturedAt, '2026-04-01T00:00:00.000Z', 'capturedAt is the REAL anchor, not the trailing null capture');
  closeDatabase();
});

test('discography: platformTotals is additive — every pre-existing release field is untouched', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const R1 = 'rrrrrrrr-0000-0000-0000-000000000pt5';
  seedRelease(db, R1, A1, 'Additive Check', 'single', '2026-03-01');
  // 2026-09-24 optimize-16 U26: the young guard also needs EVIDENCE — a capture reaching back to the prior window's start (anchor − 2·window) — so this percent-renders fixture observes one earlier point.
  seedPoint(db, R1, 'spotify', '2026-03-26T00:00:00.000Z', 900);
  seedPoint(db, R1, 'spotify', '2026-04-02T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-04-10T00:00:00.000Z', 1500);

  const result = loadDiscography(A1);
  const rel = result.releases[0];
  // Every field the pre-P4-1 contract guaranteed is present and correct —
  // platformTotals is a NEW key, not a replacement for any of these.
  assert.strictEqual(rel.total, 1500);
  assert.strictEqual(rel.combinedGain.pct, 50);
  assert.deepStrictEqual(rel.sources, ['spotify']);
  assert.ok(rel.latestSources && typeof rel.latestSources === 'object');
  assert.ok(Array.isArray(rel.spark));
  assert.ok(Array.isArray(rel.platformTotals), 'platformTotals is additive, present alongside the untouched fields above');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// MUS-2: `_monotonicizeStreams` is exported as the ONE canonical cumulative-
// streams clamp so other surfaces (e.g. the Sheets Streams builder) can reuse
// it instead of reimplementing (and inevitably diverging from) the invariant.
// Pinned directly against the function, independent of DB fixtures — mirrors
// how the S6 young-subject guard pins `_isYoungForWindow`/`_guardYoungPct`.
// ---------------------------------------------------------------------------

test('_monotonicizeStreams is exported for reuse by other surfaces (MUS-2)', () => {
  assert.strictEqual(typeof _monotonicizeStreams, 'function');
});

test('_monotonicizeStreams: a below-max reading is clamped UP to the running max, per platform', () => {
  const points = [
    { platform_key: 'spotify', captured_at: '2026-01-01', streams: 1000 },
    { platform_key: 'spotify', captured_at: '2026-01-08', streams: 1200 },
    { platform_key: 'spotify', captured_at: '2026-01-15', streams: 600 }, // bad/partial scrape
  ];
  const out = _monotonicizeStreams(points);
  assert.strictEqual(out[0].streams, 1000);
  assert.strictEqual(out[1].streams, 1200);
  assert.strictEqual(out[2].streams, 1200, 'a below-max reading is rewritten up to the running max, never down');
});

test('_monotonicizeStreams: null streams (a windowed-only capture) are left untouched, never clamped to a number', () => {
  const points = [
    { platform_key: 'amazon', captured_at: '2026-01-01', streams: 5000 },
    { platform_key: 'amazon', captured_at: '2026-01-08', streams: null }, // windowed-only session
  ];
  const out = _monotonicizeStreams(points);
  assert.strictEqual(out[0].streams, 5000);
  assert.strictEqual(out[1].streams, null, 'a null (windowed/no-reading) capture is never fabricated into a number by the clamp');
});

test('_monotonicizeStreams: two platforms clamp independently (no cross-contamination)', () => {
  const points = [
    { platform_key: 'spotify', captured_at: '2026-01-01', streams: 9000 },
    { platform_key: 'apple', captured_at: '2026-01-01', streams: 100 },
    { platform_key: 'apple', captured_at: '2026-01-08', streams: 50 }, // apple dips
  ];
  const out = _monotonicizeStreams(points);
  const apple = out.filter((p) => p.platform_key === 'apple');
  assert.strictEqual(apple[1].streams, 100, 'apple clamps against its OWN running max, not spotify’s');
});
