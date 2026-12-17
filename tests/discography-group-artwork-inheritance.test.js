'use strict';

// E-9: group-parent artwork inheritance.
//
// Owner report: "The Daydreamer doesn't seem to show the album art." Ground
// truth (read-only DB copy): releases carries TWO 'The Daydreamer' rows for
// the artist — a per-platform MEMBER row with payload_json.artworkUrl (an
// Apple mzstatic URL) and the manual-grouping PARENT row whose payload_json is
// just {"grouping":"manual"} — no artwork of its own. Every surface that reads
// a group's artwork off the PARENT row (loadDiscography's topLevelEntities /
// publicReleases group rows, and loadReleaseDetail's group path) therefore
// showed nothing, even though real art exists one hop away on a member.
//
// This file pins the fix: a group parent with no artwork of its own inherits
// the newest member's artwork (deterministic by releaseDate), and stays
// honestly null when NO member carries artwork either.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'discography-group-art-'));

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
  bootstrap(path.join(TEST_BASE, `disco-group-art-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-1111-0000-0000-0000000000a1';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

// releaseDate + optional artworkUrl (payload_json.artworkUrl), matching the
// real member-row shape recorded in production (an Apple mzstatic URL).
function seedRelease(db, id, accountId, title, releaseDate, artworkUrl) {
  const payload = artworkUrl ? JSON.stringify({ artworkUrl }) : '{}';
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, ?, ?, ?)
  `).run(id, accountId, title, releaseDate, `title:${id}`, payload, NOW, NOW);
}

function seedPoint(db, releaseId, platformKey, capturedAt, streams) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

test('E-9: group parent with no artwork inherits the NEWEST member\'s artwork (loadDiscography top-level + topReleases)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Elias Thorne III');

  const OLDER = 'bbbbbbbb-0000-0000-0000-000000000001'; // older member, no art
  const NEWER = 'bbbbbbbb-0000-0000-0000-000000000002'; // newer member, HAS art (the real-world case)
  const ART = 'https://is1-ssl.mzstatic.com/image/thumb/Music/example/artwork.jpg';

  seedRelease(db, OLDER, A1, 'The Daydreamer (Apple)', '2026-02-01', null);
  seedRelease(db, NEWER, A1, 'The Daydreamer (Spotify)', '2026-02-28', ART);
  seedPoint(db, OLDER, 'apple', '2026-02-01T00:00:00.000Z', 100);
  seedPoint(db, NEWER, 'spotify', '2026-02-28T00:00:00.000Z', 200);

  const g = createReleaseGroup({
    accountId: A1, title: 'The Daydreamer', releaseType: 'ep',
    memberReleaseIds: [OLDER, NEWER],
  });
  // Parent payload_json is exactly {"grouping":"manual"} — never touches
  // artwork of its own. Confirms the ground-truth fixture shape.
  const parentRow = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(g.id);
  assert.equal(JSON.parse(parentRow.payload_json).artworkUrl, undefined, 'parent carries no artwork of its own');

  const result = loadDiscography(A1);
  const group = result.releases.find((r) => r.id === g.id);
  assert.ok(group, 'group row present at top level');
  assert.equal(group.artworkUrl, ART, 'group row inherits the newest member\'s artwork');

  // Same rollup path feeds the summary "Top release" card (topReleases /
  // topLevelEntities) — must agree, since the Music catalog momentum card,
  // the growth family row, and the compare release-universe picker (via the
  // discography adapter's mapRelease) all read whichever of these two the
  // surface consumes.
  const top = result.topReleases.find((r) => r.id === g.id);
  assert.ok(top, 'group present in topReleases');
  assert.equal(top.artworkUrl, ART, 'topReleases rollup also inherits the newest member\'s artwork');
  closeDatabase();
});

test('E-9: group parent artwork stays honestly null when NO member carries artwork', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const M1 = 'cccccccc-0000-0000-0000-000000000001';
  const M2 = 'cccccccc-0000-0000-0000-000000000002';
  seedRelease(db, M1, A1, 'Track 1', '2026-02-01', null);
  seedRelease(db, M2, A1, 'Track 2', '2026-02-10', null);
  seedPoint(db, M1, 'spotify', '2026-02-01T00:00:00.000Z', 100);
  seedPoint(db, M2, 'spotify', '2026-02-10T00:00:00.000Z', 200);

  const g = createReleaseGroup({
    accountId: A1, title: 'No Art Album', releaseType: 'album', memberReleaseIds: [M1, M2],
  });

  const result = loadDiscography(A1);
  const group = result.releases.find((r) => r.id === g.id);
  assert.equal(group.artworkUrl, null, 'never a fabricated URL — null when no member has art either');

  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.artworkUrl, null, 'release-detail path is equally honest about no art');
  closeDatabase();
});

test('E-9: loadReleaseDetail(group) inherits the newest member\'s artwork the same way the list view does', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const OLDER = 'dddddddd-0000-0000-0000-000000000001';
  const NEWER = 'dddddddd-0000-0000-0000-000000000002';
  const OLD_ART = 'https://is1-ssl.mzstatic.com/image/thumb/Music/old-art.jpg';
  const NEW_ART = 'https://is1-ssl.mzstatic.com/image/thumb/Music/new-art.jpg';

  seedRelease(db, OLDER, A1, 'Song A', '2026-01-01', OLD_ART);
  seedRelease(db, NEWER, A1, 'Song B', '2026-01-15', NEW_ART);
  seedPoint(db, OLDER, 'spotify', '2026-01-01T00:00:00.000Z', 100);
  seedPoint(db, NEWER, 'spotify', '2026-01-15T00:00:00.000Z', 200);

  const g = createReleaseGroup({
    accountId: A1, title: 'Mixed Art Album', releaseType: 'album',
    memberReleaseIds: [OLDER, NEWER],
  });

  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.isGroup, true);
  assert.equal(detail.artworkUrl, NEW_ART, 'picks the NEWEST member\'s art, not the first-listed member\'s');
  closeDatabase();
});

test('E-9: a standalone (non-group) release is unaffected — carries only its own artwork, never a neighbor\'s', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const SOLO = 'eeeeeeee-0000-0000-0000-000000000001';
  seedRelease(db, SOLO, A1, 'Solo Single', '2026-03-01', null);
  seedPoint(db, SOLO, 'spotify', '2026-03-01T00:00:00.000Z', 50);

  const result = loadDiscography(A1);
  const solo = result.releases.find((r) => r.id === SOLO);
  assert.equal(solo.artworkUrl, null, 'standalone release with no art stays honestly null (no group to borrow from)');
  closeDatabase();
});
