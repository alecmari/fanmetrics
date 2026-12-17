'use strict';

// Regression guards for the Calendar read model's per-platform_key shape.
//
//   - Finding 5: trackedPlatforms + platformCounts must be keyed per
//     `platform_key` (not collapsed by base). Compound accounts like
//     `instagram` + `instagram_2` must stay distinct with distinct counts.
//   - Finding 9: an enabled platform with zero posts this month must still
//     surface in trackedPlatforms so the UI can show the honest empty state.
//
// These hit the BACKEND read model only (electron/v2/read-models/
// calendar-read-model.js). The renderer-side calendar view that once consumed
// this shape as a per-platform pill filter row was retired in the 3.5 rewire
// (dropped the platform-pill row for color-by/type/performance controls), and
// the whole Calendar screen was retired again at S3-T4 (Timeline replaces it
// — see docs/v5-redesign/S3-TIMELINE-DECISIONS.md D4). This backend read model
// itself STAYS: post-history-read-model.js still composes it, and
// timeline-read-model.js documents (in its own header comment) why it
// deliberately does NOT reuse loadCalendar() — different windowing shape —
// re-implementing only the matching engagement-sum formula instead.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron before any DB imports (read-model side only).
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-compound-pills-'));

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

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `calendar-compound-${_counter}.sqlite`);
  bootstrap(dbPath);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-04-15T12:00:00.000Z';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, null, NOW, NOW);
}

// Extended platform seed that carries label/username/profile_url so we can
// exercise every branch of the renderer's label-priority chain.
function seedPlatform(db, accountId, platformKey, basePlatform, opts = {}) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
  `).run(
    accountId,
    platformKey,
    basePlatform,
    opts.label || null,
    opts.username || null,
    opts.profileUrl || null,
    NOW,
    NOW,
  );
}

function seedPost(db, accountId, platformKey, basePlatform, externalId, publishedAt) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    'Test post', null, publishedAt, NOW, null);
}

function seedSnapshot(db, accountId, platformKey, basePlatform, opts = {}) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId, platformKey, basePlatform,
    opts.snapshotDate || '2026-04-01',
    opts.scrapedAt || NOW,
    opts.followers != null ? opts.followers : null,
    opts.monthlyListeners != null ? opts.monthlyListeners : null,
    opts.listeners != null ? opts.listeners : null,
  );
}

// ---------------------------------------------------------------------------
// Backend: calendar-read-model shape
// ---------------------------------------------------------------------------

test('calendar read model: trackedPlatforms returned per platform_key with label/username/profile_url', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000aa';
  seedAccount(db, A, 'Artist');
  seedPlatform(db, A, 'instagram',   'instagram', { label: null, username: 'primary', profileUrl: 'https://instagram.com/primary' });
  seedPlatform(db, A, 'instagram_2', 'instagram', { label: null, username: 'second',  profileUrl: 'https://instagram.com/second' });
  seedPlatform(db, A, 'tiktok',      'tiktok',    { label: 'Brand TikTok', username: 'brand', profileUrl: null });

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);

  const byKey = Object.fromEntries(result.trackedPlatforms.map((p) => [p.platformKey, p]));
  assert.ok(byKey.instagram,   'expected instagram tracked entry');
  assert.ok(byKey.instagram_2, 'expected instagram_2 tracked entry (NOT collapsed into instagram)');
  assert.ok(byKey.tiktok,      'expected tiktok tracked entry');

  // Both compound keys share basePlatform but retain distinct platformKey.
  assert.strictEqual(byKey.instagram.basePlatform, 'instagram');
  assert.strictEqual(byKey.instagram_2.basePlatform, 'instagram');
  assert.notStrictEqual(byKey.instagram.platformKey, byKey.instagram_2.platformKey);

  // Passthrough: label/username/profileUrl surface to the renderer so it can
  // derive disambiguating pill labels without a second IPC hop.
  assert.strictEqual(byKey.instagram.username, 'primary');
  assert.strictEqual(byKey.instagram_2.username, 'second');
  assert.strictEqual(byKey.tiktok.label, 'Brand TikTok');
  assert.strictEqual(byKey.instagram.profileUrl, 'https://instagram.com/primary');

  closeDatabase();
});

test('calendar read model: streaming/pitching platforms excluded from trackedPlatforms (posting calendar)', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000ac';
  seedAccount(db, A, 'Artist');
  // Posting platforms — must appear (even instagram with just one post).
  seedPlatform(db, A, 'instagram', 'instagram', { username: 'eliasthorne' });
  seedPlatform(db, A, 'tiktok',    'tiktok',    { username: 'eliasthorne' });
  // Streaming / pitching destinations — must NOT appear ("no posts this month"
  // on Spotify is meaningless noise in a posting calendar). Give them real reach
  // so they're excluded as NON-POSTING, not merely as zero-data zombies.
  seedPlatform(db, A, 'spotify',      'spotify',      { label: 'Elias Thorne III' });
  seedPlatform(db, A, 'youtubemusic', 'youtubemusic', { username: 'music.youtube.com/channel/UCabc' });
  seedPlatform(db, A, 'soundcloud',   'soundcloud',   { username: 'elias-thorne-283427224' });
  seedPlatform(db, A, 'groover',      'groover');
  seedSnapshot(db, A, 'spotify',    'spotify',    { monthlyListeners: 2776 });
  seedSnapshot(db, A, 'soundcloud', 'soundcloud', { followers: 14 });
  seedPost(db, A, 'instagram', 'instagram', 'p1', '2026-04-05T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);
  const keys = new Set(result.trackedPlatforms.map((p) => p.platformKey));

  assert.ok(keys.has('instagram'), 'posting platform instagram present');
  assert.ok(keys.has('tiktok'),    'posting platform tiktok present');
  assert.ok(!keys.has('spotify'),      'streaming spotify excluded from posting calendar');
  assert.ok(!keys.has('youtubemusic'), 'streaming youtubemusic excluded');
  assert.ok(!keys.has('soundcloud'),   'streaming soundcloud excluded');
  assert.ok(!keys.has('groover'),      'pitching groover excluded');

  closeDatabase();
});

test('calendar read model: platformCounts keyed per platform_key (instagram vs instagram_2 stay separate)', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000ab';
  seedAccount(db, A, 'Artist');
  seedPlatform(db, A, 'instagram',   'instagram');
  seedPlatform(db, A, 'instagram_2', 'instagram');
  // 3 posts on primary IG, 1 post on secondary IG — all in April 2026.
  seedPost(db, A, 'instagram',   'instagram', 'p1', '2026-04-05T12:00:00.000Z');
  seedPost(db, A, 'instagram',   'instagram', 'p2', '2026-04-10T12:00:00.000Z');
  seedPost(db, A, 'instagram',   'instagram', 'p3', '2026-04-15T12:00:00.000Z');
  seedPost(db, A, 'instagram_2', 'instagram', 'q1', '2026-04-20T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);

  // Counts must NOT collapse by base — that would hide which handle is active.
  assert.strictEqual(result.platformCounts.instagram,   3);
  assert.strictEqual(result.platformCounts.instagram_2, 1);
  assert.strictEqual(result.totalPosts, 4);

  closeDatabase();
});

test('calendar read model: enabled platform with zero posts still surfaces in trackedPlatforms', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000ac';
  seedAccount(db, A, 'Artist');
  seedPlatform(db, A, 'instagram', 'instagram');
  seedPlatform(db, A, 'tiktok',    'tiktok');
  // Only one platform has posts this month — the other must still be tracked.
  seedPost(db, A, 'instagram', 'instagram', 'p1', '2026-04-10T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);

  const keys = result.trackedPlatforms.map((p) => p.platformKey).sort();
  assert.deepStrictEqual(keys, ['instagram', 'tiktok']);
  assert.strictEqual(result.platformCounts.instagram, 1);
  assert.ok(!result.platformCounts.tiktok, 'tiktok count should be absent when the month has no tiktok posts');

  closeDatabase();
});

// ── Lifetime-activity signal (zombie-account exclusion, artist-switcher parity) ─
// The read model stamps hasLifetimeData per platform_key so the calendar view
// can drop zero-data zombie accounts (0 posts ever AND 0 reach ever) from the
// gap strip + filter chips — mirroring renderArtistSwitch's active/zombie split
// (postCount>0 || totalReach>0).
test('calendar read model: hasLifetimeData true when a platform has lifetime posts (in ANY month)', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000ad';
  seedAccount(db, A, 'Artist');
  seedPlatform(db, A, 'instagram', 'instagram');
  // A post in JANUARY (NOT the requested April month) — lifetime activity is
  // all-time, so it must still mark the platform active.
  seedPost(db, A, 'instagram', 'instagram', 'old1', '2026-01-10T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);
  const byKey = Object.fromEntries(result.trackedPlatforms.map((p) => [p.platformKey, p]));
  assert.strictEqual(byKey.instagram.hasLifetimeData, true, 'lifetime post → active');
  assert.strictEqual(byKey.instagram.lifetimePostCount, 1);

  closeDatabase();
});

test('calendar read model: hasLifetimeData true on reach alone (a follower snapshot, no posts)', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000ae';
  seedAccount(db, A, 'Artist');
  // A POSTING platform (youtube) connected with followers but no posts yet —
  // streaming platforms are excluded from the posting calendar entirely, so the
  // reach-alone-keeps-it case is exercised with a posting platform.
  seedPlatform(db, A, 'youtube', 'youtube');
  seedSnapshot(db, A, 'youtube', 'youtube', { followers: 1992 });

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);
  const byKey = Object.fromEntries(result.trackedPlatforms.map((p) => [p.platformKey, p]));
  assert.strictEqual(byKey.youtube.hasLifetimeData, true, 'reach alone → active');
  assert.ok(byKey.youtube.lifetimeReach >= 1992, 'base-aware reach picked up followers');

  closeDatabase();
});

test('calendar read model: hasLifetimeData FALSE for a zombie platform (0 posts ever, 0 reach ever)', () => {
  freshDb();
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-0000000000af';
  seedAccount(db, A, 'Artist');
  // Active IG (has a post) alongside a zombie Facebook page (a POSTING platform
  // that's enabled but never posted, never snapshotted). Streaming zombies are
  // already excluded by the non-posting filter; hasLifetimeData now governs dead
  // POSTING accounts so the view can still drop them from the strip + chips.
  seedPlatform(db, A, 'instagram', 'instagram');
  seedPlatform(db, A, 'facebook', 'facebook', { label: 'Dead Page' });
  seedPost(db, A, 'instagram', 'instagram', 'p1', '2026-04-10T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A, 2026, 4);
  const byKey = Object.fromEntries(result.trackedPlatforms.map((p) => [p.platformKey, p]));
  // Both still surface in the read model (the view does the hasLifetimeData filtering)…
  assert.ok(byKey.instagram && byKey.facebook, 'both posting platforms returned by the read model');
  assert.strictEqual(byKey.instagram.hasLifetimeData, true, 'IG with a post is active');
  assert.strictEqual(byKey.facebook.hasLifetimeData, false, 'the zombie Facebook page is inactive');

  closeDatabase();
});
