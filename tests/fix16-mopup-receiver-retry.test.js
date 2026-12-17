'use strict';

// fix16 mop-up merge-move-r2-5: the writer moves a post from one artist to
// another (a merge, a move or an Undo). When the new owner's head is offered
// before the old owner's, it clashes with the id the stale partition still
// holds. The receiver now tries that head once more in the same check, after
// the old owner's head applied, instead of leaving the artist refused until
// the next poll (about 30 minutes).
// No network, no Electron, no live profile: a fake relay and temp DBs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-mopup-recv');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };

function freshDb(name) {
  const file = path.join(BASE, name);
  for (const s of ['', '-wal', '-shm']) fs.rmSync(file + s, { force: true });
  bootstrap(file);
  closeDatabase();
  return file;
}
function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}
const count = (db, sql, ...a) => db.prepare(sql).get(...a).n;

for (const [from, to] of [['acct-z', 'acct-a'], ['acct-a', 'acct-z']]) {
  test(`merge-move-r2-5: a post moved ${from} -> ${to} lands in one check, whatever order the heads come in`, async () => {
    const keys = generateDeviceKeys('w');
    const relay = createFakeEditionRelay({ devices: {
      'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true },
      'install-r': { id: 'dev-r', publicKey: 'x', writer: false },
    } });
    const wfile = freshDb(`w-${from}.db`);
    const W = open(wfile);
    const ids = ['acct-a', 'acct-z'];
    for (const id of ids) W.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
    W.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(from, 'tiktok', 'tiktok', 'p-moving', 'ck-moving', NOW);
    W.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(to, 'tiktok', 'tiktok', 'p-stays', 'ck-stays', NOW);
    const accounts = { accounts: ids.map((id) => ({ id, name: id, platforms: {} })) };
    const pub = createEditionPublisher({
      relay,
      getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
      getSigningKey: async () => keys.signPrivPkcs8,
      sourceDbPath: wfile,
      recordBuilt: (r) => build.recordBuiltEdition(W, r),
      workDir: path.join(BASE, `work-${from}`),
      getAccounts: () => accounts,
      getSettings: () => ({ workspaceName: 't' }),
    });
    await pub.publishNow();

    const R = open(freshDb(`r-${from}.db`));
    const recv = createEditionReceiver({
      relay,
      getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
      getDb: () => R,
      statePath: path.join(BASE, `r-${from}-state.json`),
      applyOptions: APPLY,
    });
    const first = await recv.checkNow();
    assert.equal(first.status, 'ok', JSON.stringify(first));
    assert.equal(count(R, 'SELECT COUNT(*) n FROM posts WHERE account_id = ?', from), 1);

    // The writer moves the post, keeping its id (what a merge or an Undo does).
    W.prepare("UPDATE posts SET account_id = ? WHERE external_post_id = 'p-moving'").run(to);
    await pub.publishNow();
    const second = await recv.checkNow();
    assert.equal(second.status, 'ok', JSON.stringify(second));
    assert.equal(count(R, 'SELECT COUNT(*) n FROM posts WHERE account_id = ?', to), 2, 'the moved post is with its new artist');
    assert.equal(count(R, 'SELECT COUNT(*) n FROM posts WHERE account_id = ?', from), 0);
    assert.deepEqual(R.prepare('PRAGMA foreign_key_check').all(), []);
    W.close();
    R.close();
  });
}
