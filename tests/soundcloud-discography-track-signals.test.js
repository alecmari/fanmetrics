'use strict';

// B3 (kickoff §4e) — SoundCloud per-track likes/reposts through the
// discography pipeline (official + legacy paths, null-honest).
//
// Covers:
//   1. buildReleasesFromResult carries likes/reposts into
//      points[0].payload.signals for a RAW post shaped like the official
//      client.getUserTracks() path (electron/soundcloud/client.js).
//   2. Same for a RAW post shaped like the legacy hydration path
//      (src/scrapers/soundcloud.js mapTrackToPost) — byte-identical field
//      names (likes/shares), so one aggregation code path serves both.
//   3. Null-honesty: a track whose likes_count/reposts_count SoundCloud
//      omits (null) never gets a fabricated 0 — the key is left OUT of
//      payload.signals entirely, and a track with ALL likes/reposts null
//      omits payload.signals altogether.
//   4. discography-read-model's loadReleaseDetail surfaces the signals
//      (SIGNAL_META allowlist) end-to-end via a real SQLite DB, mirroring
//      the HARD-011 Apple avgDailyListeners/radioSpins pattern.
//
// ALL tests are OFFLINE — synthetic fixture objects only; no network calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-track-signals-'));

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
} catch (_) { /* not installed — fine */ }

const { buildReleasesFromResult } = require('../electron/v2/ingest/soundcloud-discography');
const sc = require('../src/scrapers/soundcloud');
const client = require('../electron/soundcloud/client');

// ─────────────────────────────────────────────────────────────────────────────
// 1/2. buildReleasesFromResult: likes/reposts land in payload.signals for both
//      the official-API mapped-post shape and the legacy mapped-post shape.
//      mapTrackToPost / _mapTrackToPost produce byte-identical field names
//      (likes/shares) from the same api-v2 track object, so a single track
//      fixture run through EITHER mapper must yield the same signals shape.
// ─────────────────────────────────────────────────────────────────────────────

const TRACK_FULL = {
  id: 2321029664,
  title: 'Hidden Gems',
  permalink_url: 'https://soundcloud.com/octobersveryown/national-treasures-1',
  playback_count: 249220,
  likes_count: 8375,
  comment_count: 91,
  reposts_count: 62,
  created_at: '2026-05-15T07:23:33Z',
};

const TRACK_NULLS = {
  id: 1502083036,
  title: 'Particles',
  permalink_url: 'https://soundcloud.com/eliasthorne/particles',
  playback_count: 5000,
  likes_count: null,
  comment_count: null,
  reposts_count: null,
  created_at: '2023-04-28T10:37:52Z',
};

const TRACK_ZERO_REPOSTS = {
  id: 999,
  title: 'Zero Reposts Track',
  permalink_url: 'https://soundcloud.com/x/zero-reposts',
  playback_count: 100,
  likes_count: 0,
  comment_count: 0,
  reposts_count: 0,
  created_at: '2026-01-01T00:00:00Z',
};

test('B3: buildReleasesFromResult surfaces likes/reposts under payload.signals (official client.getUserTracks mapped shape)', () => {
  const post = client._mapTrackToPost(TRACK_FULL);
  const raw = { platform: 'SoundCloud', recent_posts: [post] };
  const releases = buildReleasesFromResult(raw, '2026-06-11');

  assert.equal(releases.length, 1);
  const point = releases[0].points[0];
  assert.equal(point.streams, 249220, 'plays unaffected by the additive change');
  assert.ok(point.payload.signals, 'signals object present');
  assert.equal(point.payload.signals.likes, 8375);
  assert.equal(point.payload.signals.reposts, 62);
});

test('B3: buildReleasesFromResult surfaces likes/reposts under payload.signals (legacy hydration mapTrackToPost shape)', () => {
  const post = sc.mapTrackToPost(TRACK_FULL);
  const raw = { platform: 'SoundCloud', recent_posts: [post] };
  const releases = buildReleasesFromResult(raw, '2026-06-11');

  assert.equal(releases.length, 1);
  const point = releases[0].points[0];
  assert.equal(point.streams, 249220);
  assert.ok(point.payload.signals, 'signals object present');
  assert.equal(point.payload.signals.likes, 8375);
  assert.equal(point.payload.signals.reposts, 62);
});

test('B3: official and legacy mappers produce byte-identical signals for the same track (SC-VAL-1 parity)', () => {
  const officialPost = client._mapTrackToPost(TRACK_FULL);
  const legacyPost = sc.mapTrackToPost(TRACK_FULL);

  const officialReleases = buildReleasesFromResult(
    { platform: 'SoundCloud', recent_posts: [officialPost] }, '2026-06-11'
  );
  const legacyReleases = buildReleasesFromResult(
    { platform: 'SoundCloud', recent_posts: [legacyPost] }, '2026-06-11'
  );

  assert.deepEqual(
    officialReleases[0].points[0].payload.signals,
    legacyReleases[0].points[0].payload.signals
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Null-honesty
// ─────────────────────────────────────────────────────────────────────────────

test('B3: null-honesty — a track with all likes/reposts null omits payload.signals entirely (no fabricated 0)', () => {
  const post = client._mapTrackToPost(TRACK_NULLS);
  const raw = { platform: 'SoundCloud', recent_posts: [post] };
  const releases = buildReleasesFromResult(raw, '2026-06-11');

  assert.equal(releases.length, 1, 'plays=5000 still produces a release (only likes/reposts are null)');
  const point = releases[0].points[0];
  assert.equal(point.streams, 5000);
  assert.equal(point.payload.signals, undefined, 'signals key entirely absent, never {} or fabricated zeros');
});

test('B3: null-honesty — a genuine 0 (not null) is preserved, not confused with missing', () => {
  const post = client._mapTrackToPost(TRACK_ZERO_REPOSTS);
  const raw = { platform: 'SoundCloud', recent_posts: [post] };
  const releases = buildReleasesFromResult(raw, '2026-06-11');

  const point = releases[0].points[0];
  assert.ok(point.payload.signals, 'signals present because 0 is a real (non-null) value');
  assert.equal(point.payload.signals.likes, 0);
  assert.equal(point.payload.signals.reposts, 0);
});

test('B3: MAX-plays pick also carries that winning row\'s likes/reposts (does not stitch mismatched rows)', () => {
  // Two rows, same normalized title (re-upload scenario): the second has
  // higher plays AND different likes/reposts. The winner's likes/reposts
  // must travel with it — not the first row's.
  const raw = {
    platform: 'SoundCloud',
    recent_posts: [
      { id: 'a', title: 'Same Title', plays: 100, likes: 5, shares: 1 },
      { id: 'b', title: 'Same Title', plays: 999, likes: 42, shares: 7 },
    ],
  };
  const releases = buildReleasesFromResult(raw, '2026-06-11');
  assert.equal(releases.length, 1);
  const point = releases[0].points[0];
  assert.equal(point.streams, 999, 'kept the max-plays row');
  assert.equal(point.payload.signals.likes, 42, 'likes came from the SAME row as the winning plays');
  assert.equal(point.payload.signals.reposts, 7);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3b. DISPLAY-TITLE FIDELITY.
//
// buildReleasesFromResult once emitted the CANONICAL-KEY normalizer's output
// (electron/v2/db/helpers/release-title.js — lowercases, NFKD-folds, strips
// "(feat …)", collapses punctuation) as the display `title`. That flowed through
// releases-mirror into the releases upsert's
// `ON CONFLICT … DO UPDATE SET title = excluded.title`, so every SoundCloud
// scrape rewrote releases.title to the lowercased key form ('Marlow' → 'marlow')
// — and titles flapped whenever the YouTube Music lane (which uses a DIFFERENT
// same-named normalizer that preserves case) wrote the same release.
//
// The rule these tests pin: emitted titles are byte-identical to the scraper's
// raw titles, while GROUPING still folds variants by the canonical key.
// ─────────────────────────────────────────────────────────────────────────────

test('titles pass through RAW — proper case, punctuation and feat-credits preserved byte-for-byte', () => {
  const rawTitles = [
    'Marlow',
    "Don't Look Back (feat. Ava Lindqvist)",
    'Watch the Clock',
    'CAPS LOCK ANTHEM',
    'Résumé — Pt. II',
  ];
  const releases = buildReleasesFromResult(
    {
      platform: 'SoundCloud',
      recent_posts: rawTitles.map((title, i) => ({ id: String(i), title, plays: 100 + i })),
    },
    '2026-06-11'
  );

  assert.equal(releases.length, rawTitles.length, 'each distinct title is its own release');
  assert.deepEqual(
    releases.map((r) => r.title).sort(),
    rawTitles.slice().sort(),
    'emitted titles are byte-identical to the scraped titles'
  );
});

test("apostrophe + '(feat. X)' survives intact on the display title (latent punctuation-loss fix)", () => {
  const RAW = "Don't Look Back (feat. Ava Lindqvist)";
  const releases = buildReleasesFromResult(
    { platform: 'SoundCloud', recent_posts: [{ id: '1', title: RAW, plays: 4242 }] },
    '2026-06-11'
  );
  assert.equal(releases.length, 1);
  assert.equal(releases[0].title, RAW);
  // Prove the old behaviour is really gone: the canonical key drops the
  // apostrophe AND the whole feat-credit, so key !== display.
  const { normalizeReleaseTitle } = require('../electron/v2/db/helpers/release-title');
  assert.equal(normalizeReleaseTitle(RAW), 'don t look back');
  assert.notEqual(releases[0].title, normalizeReleaseTitle(RAW));
});

test('grouping still folds by the CANONICAL key while display stays raw (case/punctuation variants collapse)', () => {
  // Three scraped rows that are the SAME release under the canonical rule
  // (case, punctuation, and a feat-credit all fold away). They must collapse to
  // ONE release keeping MAX plays, and the surviving display title must be the
  // raw title of the winning (max-plays) row — not a lowercased key.
  const releases = buildReleasesFromResult(
    {
      platform: 'SoundCloud',
      recent_posts: [
        { id: 'a', title: 'watch the clock', plays: 100 },
        { id: 'b', title: 'Watch the Clock (feat. Someone)', plays: 900 },
        { id: 'c', title: 'Watch  the  Clock', plays: 50 },
      ],
    },
    '2026-06-11'
  );

  assert.equal(releases.length, 1, 'canonical key still folds all three variants into one release');
  assert.equal(releases[0].points[0].streams, 900, 'MAX plays kept, not summed');
  assert.equal(
    releases[0].title,
    'Watch the Clock (feat. Someone)',
    'display title is the winning row\'s RAW title'
  );
  assert.equal(releases[0].points[0].payload.track_id, 'b');
});

test('a whitespace-only / punctuation-only title is still skipped (empty canonical key)', () => {
  const releases = buildReleasesFromResult(
    {
      platform: 'SoundCloud',
      recent_posts: [
        { id: 'a', title: '   ', plays: 10 },
        { id: 'b', title: '---', plays: 20 },
        { id: 'c', title: 'Real Title', plays: 30 },
      ],
    },
    '2026-06-11'
  );
  assert.deepEqual(releases.map((r) => r.title), ['Real Title']);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Read-model exposure (end-to-end via a real SQLite DB), mirroring the
//    HARD-011 Apple avgDailyListeners/radioSpins pattern in
//    discography-hardening-s1.test.js.
// ─────────────────────────────────────────────────────────────────────────────

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `sc-track-signals-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000b3';
const R1 = 'rrrrrrrr-0000-0000-0000-0000000000b3';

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
    VALUES (?, ?, ?, ?, 'api', ?)
  `).run(releaseId, platformKey, capturedAt, streams, JSON.stringify(payload || {}));
}

test('B3: loadReleaseDetail surfaces SoundCloud likes/reposts signals end-to-end (real DB)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Hidden Gems', `title:${R1}`, '2026-05-01');
  seedPoint(db, R1, 'soundcloud', '2026-06-11', 249220, {
    source: 'scraped',
    track_id: '2321029664',
    signals: { likes: 8375, reposts: 62 },
  });

  const detail = loadReleaseDetail(A1, R1);
  const scGroup = detail.signals.find((s) => s.platformKey === 'soundcloud');
  assert.ok(scGroup, 'soundcloud signal group present (was previously dropped by the SIGNAL_META allowlist)');

  const likes = scGroup.metrics.find((m) => m.key === 'likes');
  const reposts = scGroup.metrics.find((m) => m.key === 'reposts');
  assert.ok(likes, "'likes' metric surfaced");
  assert.equal(likes.label, 'Likes');
  assert.equal(likes.value, 8375);
  assert.ok(reposts, "'reposts' metric surfaced");
  assert.equal(reposts.label, 'Reposts');
  assert.equal(reposts.value, 62);
  closeDatabase();
});

test('B3: loadReleaseDetail — a SoundCloud point with no signals payload surfaces no likes/reposts (honest omission, not zeros)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Particles', `title:${R1}`, '2026-05-01');
  // No payload.signals at all — the track's likes/reposts were both null at
  // ingest time, so buildReleasesFromResult never wrote a signals key.
  seedPoint(db, R1, 'soundcloud', '2026-06-11', 5000, { source: 'scraped' });

  const detail = loadReleaseDetail(A1, R1);
  const scGroup = detail.signals.find((s) => s.platformKey === 'soundcloud');
  // _buildSignals skips a platform entirely when metrics.length === 0 — no
  // group at all is the honest outcome (not a group with zeroed-out metrics).
  assert.ok(!scGroup, 'no soundcloud signal group when there are no non-null signals to show');
  closeDatabase();
});

module.exports = {};
