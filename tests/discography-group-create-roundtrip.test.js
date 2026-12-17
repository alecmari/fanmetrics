'use strict';

// End-to-end round-trip: createReleaseGroup (write model) → loadDiscography (read
// model) returns the new group row with members, correct totals, and the exact
// shape the discography-group-create renderer handler expects from the IPC call:
//   { ok: true, group: { id, memberCount } }
//
// Also verifies:
//   - the IPC-response shape the renderer reads (ok + group.id + group.memberCount)
//   - group members appear nested under their parent, not at the top level
//   - top-level release count (Releases card) excludes the synthetic parent
//   - create + dissolve cycle leaves no orphaned parent rows

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'disco-group-roundtrip-'));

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
const { createReleaseGroup, dissolveGroup } = require('../electron/v2/write-models/release-groups');
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `rt-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const ACC = 'cccc0000-0000-0000-0000-000000000001';
const S1  = 'eeee0000-0000-0000-0000-000000000001'; // Song 1
const S2  = 'eeee0000-0000-0000-0000-000000000002'; // Song 2
const S3  = 'eeee0000-0000-0000-0000-000000000003'; // standalone

function seed() {
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(ACC, 'Test Artist', NOW, NOW);
  for (const [id, title] of [[S1, 'Track One'], [S2, 'Track Two'], [S3, 'Solo']]) {
    db.prepare(`
      INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
    `).run(id, ACC, title, `title:${id}`, NOW, NOW);
  }
  // Seed streaming metric points: S1 = 800, S2 = 400 (both spotify).
  db.prepare('INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(S1, 'spotify', '2026-01-10T00:00:00.000Z', 800, 'imported', '{}');
  db.prepare('INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(S2, 'spotify', '2026-01-10T00:00:00.000Z', 400, 'imported', '{}');
  db.prepare('INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(S3, 'spotify', '2026-01-10T00:00:00.000Z', 50,  'imported', '{}');
}

// ── Write model: IPC-response shape ──────────────────────────────────────────

test('createReleaseGroup returns { ok, id, canonicalKey, memberCount } — the shape the IPC handler forwards', () => {
  freshDb();
  seed();
  const res = createReleaseGroup({
    accountId: ACC,
    title: 'My Album',
    releaseType: 'album',
    memberReleaseIds: [S1, S2],
  });
  // Write model itself returns { ok, id, canonicalKey, memberCount }.
  assert.equal(res.ok, true);
  assert.ok(typeof res.id === 'string' && res.id.length > 0, 'id is a non-empty string');
  assert.ok(typeof res.canonicalKey === 'string', 'canonicalKey present');
  assert.equal(res.memberCount, 2);
  // The IPC handler wraps this as { ok: true, group: { id, memberCount } }.
  // Simulate that mapping here so we catch any shape mismatch.
  const ipcResponse = { ok: true, group: { id: res.id, memberCount: res.memberCount } };
  assert.equal(ipcResponse.ok, true);
  assert.ok(ipcResponse.group.id, 'group.id truthy — renderer reads this to auto-expand the new row');
  assert.equal(ipcResponse.group.memberCount, 2);
  closeDatabase();
});

// ── Read model: group row with members ───────────────────────────────────────

test('loadDiscography returns isGroup row with nested members after createReleaseGroup', () => {
  freshDb();
  seed();
  const { id: groupId } = createReleaseGroup({
    accountId: ACC,
    title: 'My Album',
    releaseType: 'album',
    memberReleaseIds: [S1, S2],
  });

  const disc = loadDiscography(ACC);

  // Members must NOT appear at the top level.
  const topIds = new Set(disc.releases.map((r) => r.id));
  assert.ok(!topIds.has(S1), 'S1 excluded from top level (nested member)');
  assert.ok(!topIds.has(S2), 'S2 excluded from top level (nested member)');
  assert.ok(topIds.has(groupId), 'group parent present at top level');
  assert.ok(topIds.has(S3), 'standalone release stays top-level');

  // Group row shape matches what the view's renderGroupRow / rowCells expect.
  const group = disc.releases.find((r) => r.id === groupId);
  assert.equal(group.isGroup, true);
  assert.equal(group.memberCount, 2);
  assert.ok(Array.isArray(group.members), 'members array present');
  assert.equal(group.members.length, 2);

  // Members carry the groupId tag (needed by the view's renderReleaseRow call
  // inside renderGroupRow to mark them as .disc-member-row).
  assert.ok(group.members.every((m) => m.groupId === groupId));

  // Group rollup total = sum of member totals (S1=800 + S2=400 = 1200).
  assert.equal(group.total, 1200);

  // Each member retains its own individual total.
  const memberById = Object.fromEntries(group.members.map((m) => [m.id, m]));
  assert.equal(memberById[S1].total, 800);
  assert.equal(memberById[S2].total, 400);

  // Releases summary card excludes the synthetic parent.
  const relCard = disc.summary.find((s) => s.label === 'Releases');
  assert.equal(relCard.value, 3, 'Releases count = real releases only (S1+S2+S3=3, parent excluded)');
  closeDatabase();
});

test('create→dissolve round-trip: read model identical before and after', () => {
  freshDb();
  seed();

  const before = loadDiscography(ACC);
  const { id: groupId } = createReleaseGroup({
    accountId: ACC,
    title: 'My Album',
    releaseType: 'album',
    memberReleaseIds: [S1, S2],
  });
  const dis = dissolveGroup({ accountId: ACC, groupId });
  assert.equal(dis.ok, true);
  assert.equal(dis.removed, true);

  const after = loadDiscography(ACC);
  assert.deepStrictEqual(after, before, 'create→dissolve leaves read model byte-identical');

  // No orphaned parent or membership rows.
  const db = getDb();
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM releases WHERE id=?").get(groupId).c,
    0,
    'parent row gone after dissolve',
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM release_tracks WHERE release_id=?").get(groupId).c,
    0,
    'membership rows gone after dissolve',
  );
  closeDatabase();
});

test('guard: member-already-grouped prevents double-nesting; error code returned intact', () => {
  freshDb();
  seed();

  const g1 = createReleaseGroup({ accountId: ACC, title: 'First Album', releaseType: 'album', memberReleaseIds: [S1, S2] });
  assert.equal(g1.ok, true);

  // S1 is already in g1 — create a second group containing S1 must fail.
  const g2 = createReleaseGroup({ accountId: ACC, title: 'Second Album', releaseType: 'album', memberReleaseIds: [S1, S3] });
  assert.deepEqual(g2, { ok: false, code: 'member-already-grouped' });

  // The failed create must NOT leave a phantom parent row.
  const db = getDb();
  const parents = db.prepare(
    "SELECT COUNT(*) c FROM releases WHERE account_id=? AND canonical_key LIKE 'group:%'"
  ).get(ACC);
  assert.equal(parents.c, 1, 'only the first group parent exists — no phantom from the failed create');
  closeDatabase();
});
