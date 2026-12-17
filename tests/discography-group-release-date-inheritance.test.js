'use strict';

// OWNER RULING 10.6c.6(a) (2026-08-27): release-date inheritance for manual
// album/EP group parents, at the SAME read-model point as the artwork
// inheritance c956a4cd added (tests/discography-group-artwork-inheritance.js
// pins that half).
//
// The defect, in the owner's own words: The Daydreamer (album, 5 songs,
// manual group) refused in Compare with "no recorded release date" — because
// the manual-grouping PARENT row carries `{"grouping":"manual"}` and nothing
// else, exactly the parent-metadata gap the artwork bug was. Compare aligns
// release panels at day 0 against the release date, so the album could not be
// compared at all while every one of its members had a date.
//
// THE RULE PINNED HERE:
//   · deterministic EARLIEST member date wins (a group's catalog history can
//     be no younger than its oldest track — the same rule the S6 young-release
//     age guard already applies via _pickGroupReleaseDate);
//   · it is SURFACED, never silent: `releaseDateInherited { date, fromId,
//     fromTitle }` rides alongside so a view can say "inherited from <member>"
//     instead of presenting it as the album's own recorded date;
//   · a parent that HAS its own date is untouched and inherits nothing;
//   · a group whose members ALL lack a date keeps the honest refusal — null,
//     never a fabricated date.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'discography-group-date-'));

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
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `disco-group-date-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-1111-0000-0000-0000000000d1';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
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
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

test('10.6c.6(a): staggered member dates — the EARLIEST wins, and the row says which member it came from', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Elias Thorne III');

  // Deliberately staggered, and deliberately NOT in date order in the member
  // list: the rule is "earliest", not "first listed" and not "newest" (which
  // is the ARTWORK rule — the two inheritances answer different questions and
  // must not quietly become one).
  const MID = 'eeeeeeee-0000-0000-0000-000000000002';
  const EARLIEST = 'eeeeeeee-0000-0000-0000-000000000003';
  const LATEST = 'eeeeeeee-0000-0000-0000-000000000001';
  seedRelease(db, MID, A1, 'Second Thoughts', '2026-03-15');
  seedRelease(db, EARLIEST, A1, 'First Light', '2026-01-09');
  seedRelease(db, LATEST, A1, 'Last Word', '2026-05-01');
  seedPoint(db, MID, 'spotify', '2026-04-01T00:00:00.000Z', 300);
  seedPoint(db, EARLIEST, 'spotify', '2026-04-01T00:00:00.000Z', 500);
  seedPoint(db, LATEST, 'spotify', '2026-05-20T00:00:00.000Z', 100);

  const g = createReleaseGroup({
    accountId: A1, title: 'The Daydreamer', releaseType: 'album',
    memberReleaseIds: [LATEST, MID, EARLIEST],
  });
  const parentRow = db.prepare('SELECT release_date FROM releases WHERE id = ?').get(g.id);
  assert.equal(parentRow.release_date, null, 'the manual-grouping parent carries no date of its own');

  const result = loadDiscography(A1);
  const group = result.releases.find((r) => r.id === g.id);
  assert.ok(group, 'group row present at top level');
  assert.equal(group.releaseDate, '2026-01-09', 'the EARLIEST member date is inherited');
  assert.ok(group.releaseDateInherited, 'and the inheritance is stated, never silent');
  assert.equal(group.releaseDateInherited.date, '2026-01-09');
  assert.equal(group.releaseDateInherited.fromId, EARLIEST);
  assert.equal(group.releaseDateInherited.fromTitle, 'First Light',
    'the member is named, so the ⓘ can read "inherited from First Light"');
  closeDatabase();
});

test('10.6c.6(a): a group parent with its OWN date inherits nothing and is not marked as inheriting', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const M1 = 'ffffffff-0000-0000-0000-000000000001';
  const M2 = 'ffffffff-0000-0000-0000-000000000002';
  seedRelease(db, M1, A1, 'Track 1', '2026-02-01');
  seedRelease(db, M2, A1, 'Track 2', '2026-02-10');
  seedPoint(db, M1, 'spotify', '2026-02-20T00:00:00.000Z', 100);
  seedPoint(db, M2, 'spotify', '2026-02-20T00:00:00.000Z', 200);

  const g = createReleaseGroup({
    accountId: A1, title: 'Dated Album', releaseType: 'album',
    releaseDate: '2026-02-14', memberReleaseIds: [M1, M2],
  });

  const group = loadDiscography(A1).releases.find((r) => r.id === g.id);
  assert.equal(group.releaseDate, '2026-02-14', 'its own recorded date stands');
  assert.equal(group.releaseDateInherited, null,
    'nothing was inherited, so nothing claims to have been');
  closeDatabase();
});

test('10.6c.6(a): all members dateless — the honest refusal is KEPT, never a fabricated date', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const M1 = '99999999-0000-0000-0000-000000000001';
  const M2 = '99999999-0000-0000-0000-000000000002';
  seedRelease(db, M1, A1, 'Undated 1', null);
  seedRelease(db, M2, A1, 'Undated 2', null);
  seedPoint(db, M1, 'spotify', '2026-02-01T00:00:00.000Z', 100);
  seedPoint(db, M2, 'spotify', '2026-02-10T00:00:00.000Z', 200);

  const g = createReleaseGroup({
    accountId: A1, title: 'Undated Album', releaseType: 'album', memberReleaseIds: [M1, M2],
  });

  const group = loadDiscography(A1).releases.find((r) => r.id === g.id);
  assert.equal(group.releaseDate, null,
    'no member has a date, so the group has none — a day-0 alignment stays refused');
  assert.equal(group.releaseDateInherited, null);
  closeDatabase();
});

test('10.6c.6(a): the two inheritances are independent — a group can take art from the NEWEST '
  + 'member and its date from the EARLIEST', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  const OLD = '77777777-0000-0000-0000-000000000001';
  const NEW = '77777777-0000-0000-0000-000000000002';
  const ART = 'https://is1-ssl.mzstatic.com/image/thumb/Music/example/artwork.jpg';
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, 'Opening', 'single', '2026-01-05', 'title:old', '{}', ?, ?)
  `).run(OLD, A1, NOW, NOW);
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, 'Closing', 'single', '2026-04-05', 'title:new', ?, ?, ?)
  `).run(NEW, A1, JSON.stringify({ artworkUrl: ART }), NOW, NOW);
  seedPoint(db, OLD, 'spotify', '2026-05-01T00:00:00.000Z', 100);
  seedPoint(db, NEW, 'spotify', '2026-05-01T00:00:00.000Z', 200);

  const g = createReleaseGroup({
    accountId: A1, title: 'Split Album', releaseType: 'album', memberReleaseIds: [OLD, NEW],
  });

  const group = loadDiscography(A1).releases.find((r) => r.id === g.id);
  assert.equal(group.artworkUrl, ART, 'artwork still comes from the NEWEST member that has it');
  assert.equal(group.releaseDate, '2026-01-05', 'the date still comes from the EARLIEST member');
  assert.equal(group.releaseDateInherited.fromTitle, 'Opening');
  closeDatabase();
});
