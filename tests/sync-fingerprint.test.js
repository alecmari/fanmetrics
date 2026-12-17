'use strict';

// Release 18 sync safety net (wave 0): electron/v2/sync/sync-fingerprint.js —
// partitionCounts counts exactly the rows partitionContentHash hashes, and
// fingerprintOf is stable. Temp DBs only; no Electron app, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('sync-fingerprint');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { partitionCounts, fingerprintOf, totalRows } = require('../electron/v2/sync/sync-fingerprint');

const NOW = '2026-10-27T00:00:00Z';

function freshDb(name) { const f = path.join(BASE, name); bootstrap(f); closeDatabase(); return f; }
function artist(db, id) { db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW); }
function post(db, acct, ext) {
  db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
}

test('partitionCounts matches the rows partitionContentHash covers, per artist and org', () => {
  const f = freshDb('fp.db');
  const db = new DatabaseSync(f);
  try {
    artist(db, 'acct-a');
    artist(db, 'acct-b');
    post(db, 'acct-a', 'p1');
    post(db, 'acct-a', 'p2');
    post(db, 'acct-b', 'p3');
    for (const format of [1, 2]) {
      const a = partitionCounts(db, 'main', 'artist:acct-a', format);
      const b = partitionCounts(db, 'main', 'artist:acct-b', format);
      assert.equal(a.posts, 2, `format ${format}`);
      assert.equal(b.posts, 1, `format ${format}`);
      assert.equal(a.accounts, 1);
      const h = build.partitionContentHash({ db, schema: 'main', partition: 'artist:acct-a', format });
      for (const [t, info] of Object.entries(h.tables)) {
        if (info && typeof info.rows === 'number') assert.equal(a[t], info.rows, `format ${format} ${t}`);
      }
      assert.deepEqual(Object.keys(a).sort(), Object.keys(h.tables).sort());
    }
    const org = partitionCounts(db, 'main', 'org', 1);
    assert.deepEqual(Object.keys(org).sort(), Object.keys(build.partitionContentHash({ db, schema: 'main', partition: 'org', format: 1 }).tables).sort());
    assert.throws(() => partitionCounts(db, 'main', 'artist:', 1), /bad partition/);
    assert.throws(() => partitionCounts(db, 'main; DROP', 'org', 1), /bad schema/);
  } finally { db.close(); }
});

test('fingerprintOf is order-independent and partition-scoped', () => {
  const x = fingerprintOf({ posts: 2, accounts: 1 }, 'artist:a');
  assert.match(x, /^[0-9a-f]{16}$/);
  assert.equal(x, fingerprintOf({ accounts: 1, posts: 2 }, 'artist:a'));
  assert.notEqual(x, fingerprintOf({ accounts: 1, posts: 3 }, 'artist:a'));
  assert.notEqual(x, fingerprintOf({ accounts: 1, posts: 2 }, 'artist:b'));
  assert.equal(totalRows({ posts: 2, accounts: 1 }), 3);
});
