'use strict';

// group-release-markers.test.js
//
// Tests for the shared group-aware release-marker derivation helper
// (_group-release-markers.js) AND its integration through the trends-hub read
// model (loadTrendsHub → markers.releases).
//
// Covers:
//   Unit (helper only, no DB):
//     1. Lone release — label = title, unchanged.
//     2. Group parent with dated members that all share the same date →
//        one marker; members suppressed; label includes type + count.
//     3. Group parent with members on DIFFERENT dates:
//        3a. Advance-single case ("The Daydreamer" — real-world fixture):
//            5 members; 4 on 2025-02-28 (anchor = modal = title-track date);
//            1 on 2025-01-08 (advance single). Feb-28 marker → group label
//            "4 of 5 tracks"; Jan-08 marker → member title only.
//        3b. Title-track precedence: the member whose title matches the group
//            title sets the anchor even if it is not on the modal date.
//        3c. Modal fallback: no title-track match; most-common date wins.
//        3d. Tie-breaker: tied modal counts → latest date.
//     4. Same-date ungrouped releases → collapsed to "N releases · …" marker.
//     5. Group parent rows: payload_json detection (no pre-resolved .members).
//     6. derivedGroupDates export: returns correct anchor dates for dateless
//        group parents; ignores groups that already have a date.
//
//   Integration (loadTrendsHub + real SQLite):
//     7. EP group in the trends hub: members suppressed, one labeled marker.
//     8. EP group with dateless parent: members' shared date used.
//     9. EP group with mixed-date members: anchor-date marker + outlier marker.
//    10. Same-date ungrouped release collapse in the hub.
//    11. Existing window-filter test: still passes (regression guard).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// ── Unit tests (pure function, no DB) ───────────────────────────────────────

const { groupReleaseMarkers, derivedGroupDates } = require('../electron/v2/read-models/_group-release-markers');

test('groupReleaseMarkers: lone release returns title as label', () => {
  const markers = groupReleaseMarkers([
    { id: 'r1', title: 'Track One', date: '2025-02-28', release_type: 'single' },
  ]);
  assert.equal(markers.length, 1);
  assert.equal(markers[0].id, 'r1');
  assert.equal(markers[0].date, '2025-02-28');
  assert.equal(markers[0].label, 'Track One');
});

test('groupReleaseMarkers: group collapse — members suppressed, group labeled with type + count', () => {
  // EP group with 3 members, all same date as the parent.
  const markers = groupReleaseMarkers([
    // Group parent — carries pre-resolved members
    {
      id: 'grp',
      title: 'Autumn Nights',
      date: '2025-02-28',
      release_type: 'ep',
      members: [
        { id: 'm1', title: 'Track A', date: '2025-02-28' },
        { id: 'm2', title: 'Track B', date: '2025-02-28' },
        { id: 'm3', title: 'Track C', date: '2025-02-28' },
      ],
    },
    // Members — should be suppressed
    { id: 'm1', title: 'Track A', date: '2025-02-28', release_type: 'single' },
    { id: 'm2', title: 'Track B', date: '2025-02-28', release_type: 'single' },
    { id: 'm3', title: 'Track C', date: '2025-02-28', release_type: 'single' },
  ]);

  // Only 1 marker: the group.
  assert.equal(markers.length, 1);
  assert.equal(markers[0].id, 'grp');
  assert.equal(markers[0].date, '2025-02-28');
  assert.equal(markers[0].label, 'Autumn Nights · EP · 3 tracks');
});

// ── 3a. The Daydreamer — real-world fixture ─────────────────────────────────
// Manual group "The Daydreamer" (release_type: 'album', own date: NULL)
// 5 members:
//   Marlow                   2025-02-28
//   Rooms I Outgrew 2025-02-28
//   The Daydreamer         2025-02-28   ← title track
//   Watch the Clock          2025-02-28
//   Pantomime                2025-01-08   ← advance single
//
// Expected:
//   Feb-28 marker → "The Daydreamer · Album · 4 of 5 tracks"
//   Jan-08 marker → "The Daydreamer · Album · Pantomime"

test('groupReleaseMarkers: The Daydreamer — anchor via title-track, honest partial count, advance single intact', () => {
  const markers = groupReleaseMarkers([
    {
      id: 'grp-ot',
      title: 'The Daydreamer',
      date: null,
      release_type: 'album',
      members: [
        { id: 'm-marlow',    title: 'Marlow',                   date: '2025-02-28' },
        { id: 'm-people',   title: 'Rooms I Outgrew', date: '2025-02-28' },
        { id: 'm-title',    title: 'The Daydreamer',         date: '2025-02-28' },
        { id: 'm-check',    title: 'Watch the Clock',          date: '2025-02-28' },
        { id: 'm-pantomime', title: 'Pantomime',                date: '2025-01-08' },
      ],
    },
    // member rows (suppressed)
    { id: 'm-marlow',    title: 'Marlow',                   date: '2025-02-28', release_type: 'single' },
    { id: 'm-people',   title: 'Rooms I Outgrew', date: '2025-02-28', release_type: 'single' },
    { id: 'm-title',    title: 'The Daydreamer',         date: '2025-02-28', release_type: 'single' },
    { id: 'm-check',    title: 'Watch the Clock',          date: '2025-02-28', release_type: 'single' },
    { id: 'm-pantomime', title: 'Pantomime',                date: '2025-01-08', release_type: 'single' },
  ]);

  // Exactly 2 markers.
  assert.equal(markers.length, 2, `expected 2 markers; got: ${JSON.stringify(markers.map(m => ({ date: m.date, label: m.label })))}`);

  const sorted = [...markers].sort((a, b) => (a.date < b.date ? -1 : 1));

  // Jan-08 marker — advance single.
  const janMarker = sorted[0];
  assert.equal(janMarker.date, '2025-01-08', 'advance single on Jan 8');
  assert.match(janMarker.label, /The Daydreamer/, 'jan marker names the group');
  assert.match(janMarker.label, /Pantomime/, 'jan marker includes advance single title');
  // Must NOT use the "N of M tracks" form (it is an outlier, not the anchor).
  assert.doesNotMatch(janMarker.label, /\d+ of \d+ tracks/, 'jan marker is not the "N of M" anchor marker');

  // Feb-28 marker — anchor date, labeled as the EP/album.
  const febMarker = sorted[1];
  assert.equal(febMarker.id, 'grp-ot', 'feb marker uses group id');
  assert.equal(febMarker.date, '2025-02-28', 'anchor date is Feb 28');
  assert.match(febMarker.label, /The Daydreamer/, 'feb marker names the group');
  assert.match(febMarker.label, /Album/, 'feb marker includes release type');
  assert.match(febMarker.label, /4 of 5 tracks/, 'feb marker shows honest partial count');
});

// ── 3b. Title-track precedence ────────────────────────────────────────────────
// Group has 3 members: title-track on minority date 2025-01-01; 2 others on
// 2025-06-01. Title-track date should WIN over the modal date.

test('groupReleaseMarkers: title-track precedence over modal date', () => {
  const markers = groupReleaseMarkers([
    {
      id: 'grp-tt',
      title: 'Night Drive',
      date: null,
      release_type: 'ep',
      members: [
        { id: 'm-tt',  title: 'Night Drive', date: '2025-01-01' }, // title track, minority date
        { id: 'm-a',   title: 'Side A',      date: '2025-06-01' },
        { id: 'm-b',   title: 'Side B',      date: '2025-06-01' },
      ],
    },
  ]);

  // Anchor should be Jan-01 (title track), not Jun-01 (modal).
  const anchor = markers.find((m) => m.id === 'grp-tt');
  assert.ok(anchor, 'anchor marker exists');
  assert.equal(anchor.date, '2025-01-01', 'title-track date is the anchor');
  assert.match(anchor.label, /Night Drive/, 'anchor label names the group');
  assert.match(anchor.label, /1 of 3 tracks/, 'anchor label shows honest partial count');

  // The two outlier members on Jun-01 emit a combined marker.
  const outlier = markers.find((m) => m.date === '2025-06-01');
  assert.ok(outlier, 'outlier marker for Jun-01 exists');
  assert.match(outlier.label, /Side A/, 'outlier lists Side A');
  assert.match(outlier.label, /Side B/, 'outlier lists Side B');
});

// ── 3c. Modal fallback ───────────────────────────────────────────────────────
// No title-track match. Most-common date should win.

test('groupReleaseMarkers: modal fallback — most-common date is anchor', () => {
  const markers = groupReleaseMarkers([
    {
      id: 'grp-modal',
      title: 'Mosaic',
      date: null,
      release_type: 'album',
      members: [
        { id: 'm1', title: 'Track One',   date: '2025-03-01' },
        { id: 'm2', title: 'Track Two',   date: '2025-03-01' },
        { id: 'm3', title: 'Track Three', date: '2025-03-01' },
        { id: 'm4', title: 'Prelude',     date: '2024-12-01' }, // outlier
      ],
    },
  ]);

  const anchor = markers.find((m) => m.id === 'grp-modal');
  assert.ok(anchor, 'anchor marker exists');
  assert.equal(anchor.date, '2025-03-01', 'modal date (3 of 4) is anchor');
  assert.match(anchor.label, /3 of 4 tracks/, 'anchor label has honest partial count');

  const outlier = markers.find((m) => m.date === '2024-12-01');
  assert.ok(outlier, 'outlier marker for Dec-01 exists');
  assert.match(outlier.label, /Prelude/, 'outlier shows prelude title');
});

// ── 3d. Tie-breaker: tied modal counts → latest date ─────────────────────────

test('groupReleaseMarkers: tie-breaker — tied modal counts use latest date as anchor', () => {
  const markers = groupReleaseMarkers([
    {
      id: 'grp-tie',
      title: 'Two Sides',
      date: null,
      release_type: 'ep',
      members: [
        { id: 'm1', title: 'Early A', date: '2025-01-01' },
        { id: 'm2', title: 'Early B', date: '2025-01-01' },
        { id: 'm3', title: 'Late A',  date: '2025-06-01' },
        { id: 'm4', title: 'Late B',  date: '2025-06-01' },
      ],
    },
  ]);

  // Both dates tie at 2 each. Latest (Jun-01) should be anchor.
  const anchor = markers.find((m) => m.id === 'grp-tie');
  assert.ok(anchor, 'anchor marker exists');
  assert.equal(anchor.date, '2025-06-01', 'latest tied date is anchor');
  assert.match(anchor.label, /2 of 4 tracks/, 'anchor label shows honest partial count');

  const outlier = markers.find((m) => m.date === '2025-01-01');
  assert.ok(outlier, 'outlier marker for Jan-01 exists');
});

test('groupReleaseMarkers: same-date ungrouped releases collapsed to "N releases"', () => {
  const markers = groupReleaseMarkers([
    { id: 'r1', title: 'Single One', date: '2025-06-01', release_type: 'single' },
    { id: 'r2', title: 'Single Two', date: '2025-06-01', release_type: 'single' },
    { id: 'r3', title: 'Single Three', date: '2025-06-01', release_type: 'single' },
  ]);

  assert.equal(markers.length, 1);
  assert.equal(markers[0].date, '2025-06-01');
  assert.match(markers[0].label, /^3 releases/);
  // All three titles should appear in the label.
  assert.match(markers[0].label, /Single One/);
  assert.match(markers[0].label, /Single Two/);
  assert.match(markers[0].label, /Single Three/);
});

test('groupReleaseMarkers: single-member group still uses member-count label', () => {
  const markers = groupReleaseMarkers([
    {
      id: 'grp',
      title: 'Solo EP',
      date: '2025-05-01',
      release_type: 'ep',
      members: [{ id: 'm1', title: 'Only Track', date: '2025-05-01' }],
    },
    { id: 'm1', title: 'Only Track', date: '2025-05-01' },
  ]);
  assert.equal(markers.length, 1);
  assert.equal(markers[0].label, 'Solo EP · EP · 1 track');
});

test('groupReleaseMarkers: empty input returns []', () => {
  assert.deepEqual(groupReleaseMarkers([]), []);
  assert.deepEqual(groupReleaseMarkers(null), []);
});

test('groupReleaseMarkers: HTML in title is escaped', () => {
  const markers = groupReleaseMarkers([
    { id: 'r1', title: '<script>alert(1)</script>', date: '2025-01-01' },
  ]);
  assert.equal(markers[0].label, '&lt;script&gt;alert(1)&lt;/script&gt;');
});

// ── derivedGroupDates export ─────────────────────────────────────────────────

test('derivedGroupDates: returns anchor date for dateless group parents', () => {
  const rows = [
    {
      id: 'grp1',
      title: 'My Album',
      date: null,
      release_type: 'album',
      members: [
        { id: 'm1', title: 'Track One', date: '2025-03-01' },
        { id: 'm2', title: 'Track Two', date: '2025-03-01' },
        { id: 'm3', title: 'Early Cut', date: '2024-11-01' },
      ],
    },
    // Group with own date — should NOT appear in the result
    {
      id: 'grp2',
      title: 'Dated EP',
      date: '2025-06-01',
      release_type: 'ep',
      members: [
        { id: 'm4', title: 'Song X', date: '2025-06-01' },
      ],
    },
    // Non-group row — should NOT appear
    { id: 'r1', title: 'Standalone', date: '2025-01-01' },
  ];

  const map = derivedGroupDates(rows);

  // grp1 should map to modal date (2025-03-01, 2 votes vs 1)
  assert.equal(map.get('grp1'), '2025-03-01', 'grp1 derives modal anchor date');

  // grp2 has its own date — not in the result (only dateless groups derive dates)
  assert.equal(map.has('grp2'), false, 'dated group not included in derivedGroupDates');

  // Standalone release not included
  assert.equal(map.has('r1'), false, 'ungrouped release not included');
});

test('derivedGroupDates: title-track precedence in derivation', () => {
  const rows = [
    {
      id: 'grp-tt',
      title: 'Aurora',
      date: null,
      release_type: 'ep',
      members: [
        { id: 'm-title', title: 'Aurora',    date: '2025-01-10' }, // title track, minority
        { id: 'm-a',     title: 'Eclipse',   date: '2025-05-01' },
        { id: 'm-b',     title: 'Solstice',  date: '2025-05-01' },
      ],
    },
  ];

  const map = derivedGroupDates(rows);
  // Title track date wins over modal date.
  assert.equal(map.get('grp-tt'), '2025-01-10', 'title-track date is the derived anchor');
});

// ── Integration tests — loadTrendsHub with a real SQLite DB ─────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'grp-markers-hub-'));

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
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');

const NOW = '2026-05-25T10:00:00.000Z';
const A1  = 'cccccccc-0000-0000-0000-000000000001';

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `grp-markers-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedAccount(db) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(A1, 'Marker Test Artist', NOW, NOW);
}

// No platform/snapshot needed — the hub returns honest-empty metrics but still
// processes markers (releases + milestones) for any account.

let _relN = 0;
function seedRelease(db, title, releaseDate, releaseType = 'single', payloadJson = '{}') {
  _relN++;
  const id = `rel-${String(_relN).padStart(8, '0')}`;
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, A1, title, releaseType, releaseDate, `ck-${_relN}`, payloadJson, NOW, NOW);
  return id;
}

function seedGroupMembership(db, parentId, memberIds) {
  for (let i = 0; i < memberIds.length; i++) {
    db.prepare(`
      INSERT INTO release_tracks (id, release_id, title, isrc, track_number, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, NULL, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(), parentId, `track-${i + 1}`, i + 1,
      JSON.stringify({ member_release_id: memberIds[i] }),
      NOW, NOW
    );
  }
}

// ── Test 7: EP group in hub → members suppressed, one labeled marker ────────

test('hub: EP group — members suppressed, group emits labeled marker with type + count', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  // 3 member singles
  const m1 = seedRelease(db, 'Rooms I Outgrew', '2025-02-28');
  const m2 = seedRelease(db, 'Second Track',            '2025-02-28');
  const m3 = seedRelease(db, 'Third Track',             '2025-02-28');

  // EP group parent (payload carries grouping:'manual')
  const groupPayload = JSON.stringify({ grouping: 'manual' });
  const grp = seedRelease(db, 'Autumn Nights', '2025-02-28', 'ep', groupPayload);
  seedGroupMembership(db, grp, [m1, m2, m3]);

  const hub = loadTrendsHub(A1, { rangeDays: 365 * 3, group: 'daily' });
  const titles = hub.markers.releases.map((r) => r.title);

  // The 3 member tracks must NOT appear as individual markers.
  assert.ok(!titles.includes('Rooms I Outgrew'), 'member track suppressed');
  assert.ok(!titles.includes('Second Track'), 'member track 2 suppressed');
  assert.ok(!titles.includes('Third Track'),  'member track 3 suppressed');

  // The group must appear once.
  const grpMarker = hub.markers.releases.find((r) => r.title === 'Autumn Nights · EP · 3 tracks');
  assert.ok(grpMarker, `expected group marker "Autumn Nights · EP · 3 tracks"; got: ${JSON.stringify(titles)}`);
  assert.equal(grpMarker.date, '2025-02-28');

  closeDatabase();
});

// ── Test 8: dateless group parent — derives date from members' shared date ──

test('hub: EP group with dateless parent — derives marker date from members', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  const m1 = seedRelease(db, 'Track Alpha', '2025-04-10');
  const m2 = seedRelease(db, 'Track Beta',  '2025-04-10');

  const groupPayload = JSON.stringify({ grouping: 'manual' });
  // Group parent has NO release_date (null)
  const grp = seedRelease(db, 'Shared Date EP', null, 'ep', groupPayload);
  seedGroupMembership(db, grp, [m1, m2]);

  const hub = loadTrendsHub(A1, { rangeDays: 365 * 3, group: 'daily' });
  const titles = hub.markers.releases.map((r) => r.title);

  assert.ok(!titles.includes('Track Alpha'), 'member alpha suppressed');
  assert.ok(!titles.includes('Track Beta'),  'member beta suppressed');

  const grpMarker = hub.markers.releases.find((r) => /Shared Date EP/.test(r.title));
  assert.ok(grpMarker, `expected group marker; got: ${JSON.stringify(titles)}`);
  assert.equal(grpMarker.date, '2025-04-10', 'group marker uses members\' shared date');

  closeDatabase();
});

// ── Test 9: mixed-date members → anchor marker (majority) + outlier marker ──

test('hub: EP with mixed-date members — anchor-date marker + advance-single outlier', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  // 3 members on Mar-15 (modal/anchor), 1 early single on Jan-20
  const m1 = seedRelease(db, 'Main Track A',   '2025-03-15');
  const m2 = seedRelease(db, 'Main Track B',   '2025-03-15');
  const m3 = seedRelease(db, 'Main Track C',   '2025-03-15');
  const m4 = seedRelease(db, 'Advance Single', '2025-01-20');

  const groupPayload = JSON.stringify({ grouping: 'manual' });
  const grp = seedRelease(db, 'Spring EP', null, 'ep', groupPayload);
  seedGroupMembership(db, grp, [m1, m2, m3, m4]);

  const hub = loadTrendsHub(A1, { rangeDays: 365 * 3, group: 'daily' });
  const releases = hub.markers.releases;

  // Should be exactly 2 markers.
  assert.equal(releases.length, 2, `expected 2 markers; got ${JSON.stringify(releases.map(r => ({ date: r.date, title: r.title })))}`);

  const jan = releases.find((r) => r.date === '2025-01-20');
  const mar = releases.find((r) => r.date === '2025-03-15');

  assert.ok(jan, 'marker for Jan advance-single date exists');
  assert.ok(mar, 'anchor marker for Mar date exists');

  // Anchor marker is labeled as the group.
  assert.match(mar.title, /Spring EP/, 'anchor marker names the group');
  assert.match(mar.title, /EP/, 'anchor marker has type word');
  assert.match(mar.title, /3 of 4 tracks/, 'anchor marker has honest partial count');

  // Advance-single marker includes the group name and track title.
  assert.match(jan.title, /Spring EP/, 'advance-single marker names the group');
  assert.match(jan.title, /Advance Single/, 'advance-single marker includes track title');

  closeDatabase();
});

// ── Test 10: same-date ungrouped release collapse in the hub ─────────────────

test('hub: same-date ungrouped releases collapsed to single "N releases" marker', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  seedRelease(db, 'Collab A', '2025-07-04');
  seedRelease(db, 'Collab B', '2025-07-04');
  seedRelease(db, 'Collab C', '2025-07-04');

  const hub = loadTrendsHub(A1, { rangeDays: 365 * 3, group: 'daily' });
  const releases = hub.markers.releases;

  assert.equal(releases.length, 1, 'three same-date singles collapsed to one marker');
  assert.match(releases[0].title, /^3 releases/);
  assert.equal(releases[0].date, '2025-07-04');
  // All titles present in the label.
  assert.match(releases[0].title, /Collab A/);
  assert.match(releases[0].title, /Collab B/);
  assert.match(releases[0].title, /Collab C/);

  closeDatabase();
});

// ── Test 11: regression — window-filter still works after the rewrite ────────

test('hub: release markers are still window-filtered after group-aware rewrite', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  // loadTrendsHub's range is anchored to SQLite date('now'), so absolute
  // fixtures eventually turn this regression test red without any product
  // change. Pin the relationship under test: one release 30 days ago is inside
  // a 90-day window; one 120 days ago is outside it.
  const today = new Date();
  const todayUtcMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const isoDaysAgo = (days) => new Date(todayUtcMs - days * 86400000).toISOString().slice(0, 10);
  seedRelease(db, 'In Window',     isoDaysAgo(30));
  seedRelease(db, 'Out Of Window', isoDaysAgo(120));

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  assert.deepEqual(hub.markers.releases.map((r) => r.title), ['In Window']);

  closeDatabase();
});
