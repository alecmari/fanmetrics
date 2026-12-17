'use strict';

// 1.8.3 review D6: the reader shrink guard counted, in `before.releases`, the
// releases only this Mac's SERVICE rows point at (a Manager's streaming
// capture made them). A base edition the writer built before it received the
// Manager's service edition does not carry them, so the guard saw a big
// release "loss" (a false warning; a block under shrink_mode=enforce) although
// the apply re-ensures those releases and loses nothing. Pins: such releases
// are left out of the count (as hold v2 leaves them out of the hold hash); a
// real loss of base releases still trips.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('shrink-guard-reader');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { createShrinkGuard, createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { partitionCounts } = require('../electron/v2/sync/sync-fingerprint');
const { evaluateShrink } = require('../electron/v2/sync/shrink-policy');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');

const NOW = '2026-10-20T12:00:00.000Z';
const LATER = '2026-10-21T12:00:00.000Z';
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
const PMAX = build.artistPartition(MAX);
const J = '{}';
const APPLY = { applyRoster: false, applySettings: false, now: NOW };
const ROSTER = { accounts: [{ id: MAX, name: 'Elias', platforms: {} }, { id: DELIA, name: 'Delia', platforms: {} }] };
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let n = 0;
function newMac(name) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db, name };
}
const outDir = (tag) => path.join(BASE, 'out', `${tag}-${++n}`);
const workDir = (tag) => path.join(BASE, 'work', `${tag}-${++n}`);

function day(i) { return new Date(Date.UTC(2026, 6, 1) + i * 86400000).toISOString().slice(0, 10); }
function seedTeam(db, { days = 30, spotify = 0 } = {}) {
  for (const [id, name] of [[MAX, 'Elias'], [DELIA, 'Delia']]) {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
  }
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
              VALUES ('rel-mel-1', ?, 'Song A', 'title:song a', ?, ?, ?)`).run(MAX, J, NOW, NOW);
  const snap = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                           VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < days; i++) snap.run(MAX, 'instagram', 'instagram', day(i), `${day(i)}T10:00:00.000Z`, 500 + i, J);
  for (let i = 0; i < 3; i++) snap.run(DELIA, 'tiktok', 'tiktok', day(i), `${day(i)}T10:00:00.000Z`, 70 + i, J);
  const pt = db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
                         VALUES ('rel-mel-1', ?, ?, ?, ?, ?)`);
  pt.run('youtube', day(0), 9, J, MAX);
  for (let i = 0; i < spotify; i++) pt.run('spotify', day(i), 100 + i, J, MAX);
}
function edition(mac, { accountId = MAX, format = 2, seq = 1, now = NOW } = {}) {
  return build.buildEdition({ sourceDbPath: mac.file, partition: build.artistPartition(accountId), outDir: outDir('a'), now, format, minSeq: seq });
}
function managerCapture(db, count) {
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const pt = db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id) VALUES (?, 'spotify', ?, ?, ?, ?)`);
  for (let i = 0; i < count; i++) {
    rel.run(`rel-cap-${i}`, MAX, `Captured ${i}`, `title:captured ${i}`, J, LATER, LATER);
    pt.run(`rel-cap-${i}`, day(i), 10 + i, J, MAX);
  }
}

test('releases only the Manager\'s service rows point at are not counted as lost by a lagging writer base edition', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const m = newMac('m');
  const first = await applyEdition(m.db, edition(w).filePath, { ...APPLY, acceptFormat2: true });
  assert.equal(first.ok, true, JSON.stringify(first));
  managerCapture(m.db, 25); // 25 new releases, each referenced only by a spotify point
  const lagging = edition(w, { seq: 2, now: LATER });
  assert.equal(lagging.manifest.tables.releases.rows, 1, 'the writer has not received the captured releases yet');
  const g = createShrinkGuard({ workDir: workDir('svc-rel'), policy: { mode: 'enforce' } });
  assert.equal(g.guard(m.db, lagging.manifest, [], {}), null, 'no false shrink for service-only releases');
  const res = await applyEdition(m.db, lagging.filePath, { ...APPLY, acceptFormat2: true, guard: g.guard });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(m.db.prepare("SELECT COUNT(*) n FROM releases WHERE id LIKE 'rel-cap-%'").get().n, 25, 'the captured releases stay');
  assert.deepEqual(g.warnings(), []);
});

test('a real loss of base releases still trips the guard', async () => {
  const w = newMac('w');
  seedTeam(w.db);
  const rel = w.db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const pt = w.db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id) VALUES (?, 'youtube', ?, ?, ?, ?)`);
  for (let i = 0; i < 30; i++) { rel.run(`rel-base-${i}`, MAX, `Base ${i}`, `title:base ${i}`, J, NOW, NOW); pt.run(`rel-base-${i}`, day(i), 5, J, MAX); }
  const r = newMac('r');
  assert.equal((await applyEdition(r.db, edition(w).filePath, { ...APPLY, acceptFormat2: true })).ok, true);
  w.db.prepare("DELETE FROM release_metric_points WHERE release_id LIKE 'rel-base-%'").run();
  w.db.prepare("DELETE FROM releases WHERE id LIKE 'rel-base-%'").run();
  const smaller = edition(w, { seq: 2, now: LATER });
  const g = createShrinkGuard({ workDir: workDir('base-rel'), policy: { mode: 'enforce' } });
  const v = g.guard(r.db, smaller.manifest, [], {});
  assert.ok(v && v.block === true, `a base release loss still blocks in enforce: ${JSON.stringify(v)}`);
  assert.ok(v.shrink.tables.some((t) => t.table === 'releases' && t.lost >= 30));
});
