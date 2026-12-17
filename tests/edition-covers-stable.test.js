'use strict';

// Cover hashes ride in the signed manifest but NOT in the partition's data
// content hash: pruning the small-cover cache or a late cover never makes an
// unchanged artist publish a new edition. A cover that changes after upload is
// re-uploaded under a new content-hashed object name; readers verify every
// cover against the signed hash before writing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('edition-covers-stable');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const covers = require('../electron/v2/sync/edition-covers');
const coverProtocol = require('../electron/cover-protocol');

const NOW = '2026-09-30T10:00:00.000Z';
const URL_A = 'https://x.test/cover-a.jpg';
const KEY = coverProtocol.coverKey(URL_A);
const jpg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(256)]);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const file = path.join(BASE, 'w.sqlite');
bootstrap(file);
closeDatabase();
{
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'A', NOW, NOW);
  db.prepare("INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at, payload_json) VALUES ('r1','a1','T','k',?,?,?)")
    .run(NOW, NOW, JSON.stringify({ artworkUrl: URL_A }));
  db.close();
}
const UD = path.join(BASE, 'ud');
const small = path.join(UD, coverProtocol.SMALL_DIR);
fs.mkdirSync(small, { recursive: true });
const coverFile = path.join(small, `${KEY}.jpg`);
const OUT = path.join(BASE, 'out');
const buildOnce = (extra) => build.buildEdition({ sourceDbPath: file, partition: 'artist:a1', outDir: OUT, coverDir: UD, now: NOW, ...extra });
const manifestOf = (e) => e.manifest;

test('cover hashes stay out of the data content hash: cache pruning / late covers do not change it', () => {
  const { contentHash, artistExtras } = build._internal;
  const tables = { t: { sha256_canonical: 'x', rows: 1 } };
  assert.equal(
    contentHash('artist:1', tables, artistExtras(null, { [KEY]: { sha256: '1'.repeat(64), ext: 'jpg' } })),
    contentHash('artist:1', tables, artistExtras(null, { [KEY]: { sha256: '2'.repeat(64), ext: 'jpg' } })),
  );

  const bytes = jpg();
  fs.writeFileSync(coverFile, bytes);
  const first = buildOnce();
  assert.ok(first, 'first build produces an edition');
  assert.equal(manifestOf(first).covers[KEY].sha256, sha(bytes), 'cover hash is still in the (signed) manifest');
  const hash1 = manifestOf(first).content_hash;

  fs.rmSync(coverFile); // sweepCoverCache pruned it
  const pruned = buildOnce({ force: true });
  assert.equal(manifestOf(pruned).content_hash, hash1, 'pruned cache: same content hash');
  assert.equal(manifestOf(pruned).covers, undefined);

  // Unchanged rows: no new edition although the cover set differs from last time.
  const state = { 'artist:a1': { content_hash: hash1, seq: 1 } };
  assert.equal(buildOnce({ lastState: state }), null, 'pruned: unchanged -> no edition');
  fs.writeFileSync(coverFile, jpg()); // cover changed / arrived later
  assert.equal(buildOnce({ lastState: state }), null, 'changed cover: unchanged -> no edition');
});

test('a changed cover is re-uploaded under a new hashed name and the reader takes it', async () => {
  const objects = new Map();
  const relay = {
    storage: {
      list: async () => [...objects.keys()].map((name) => ({ name })),
      upload: async (_b, p, bytes) => { objects.set(p.split('/').pop(), bytes); },
      download: async (_b, p) => objects.get(p.split('/').pop()),
    },
  };
  const db = new DatabaseSync(file, { readOnly: true });
  const v1 = jpg();
  fs.writeFileSync(coverFile, v1);
  const args = { relay, db, userDataDir: UD, orgId: 'o', scopeId: 's', accountId: 'a1' };
  const r1 = await covers.publishCovers(args);
  assert.deepEqual(r1.uploaded, [KEY]);
  assert.equal((await covers.publishCovers(args)).uploaded.length, 0, 'same bytes: not re-uploaded');

  const v2 = jpg();
  fs.writeFileSync(coverFile, v2);
  const r2 = await covers.publishCovers(args);
  assert.deepEqual(r2.uploaded, [KEY], 'changed bytes are re-uploaded');
  assert.equal(objects.size, 2);

  // Reader holding v1 locally, signed manifest now says v2 -> refreshed.
  const RUD = path.join(BASE, 'rud');
  fs.mkdirSync(path.join(RUD, coverProtocol.SMALL_DIR), { recursive: true });
  fs.writeFileSync(path.join(RUD, coverProtocol.SMALL_DIR, `${KEY}.jpg`), v1);
  const rr = await covers.receiveCovers({ ...args, userDataDir: RUD, expected: { [KEY]: { sha256: sha(v2), ext: 'jpg' } } });
  assert.deepEqual(rr.downloaded, [KEY]);
  assert.ok(fs.readFileSync(path.join(RUD, coverProtocol.SMALL_DIR, `${KEY}.jpg`)).equals(v2));

  // Mismatch / unsigned are still refused (and nothing is written).
  const RUD2 = path.join(BASE, 'rud2');
  const bad = await covers.receiveCovers({ ...args, userDataDir: RUD2, expected: { [KEY]: { sha256: sha(jpg()), ext: 'jpg' } } });
  assert.deepEqual(bad.downloaded, [], 'a hash with no matching object is never written');
  assert.deepEqual(bad.missingRemote, [KEY]);
  const unsigned = await covers.receiveCovers({ ...args, userDataDir: RUD2, expected: {} });
  assert.deepEqual(unsigned.unverified, [KEY]);
  assert.equal(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(KEY), RUD2), null);

  // Tampered bytes under the signed name: refused.
  objects.set(`${KEY}-${sha(v2).slice(0, 16)}.jpg`, jpg());
  const RUD3 = path.join(BASE, 'rud3');
  const evil = await covers.receiveCovers({ ...args, userDataDir: RUD3, expected: { [KEY]: { sha256: sha(v2), ext: 'jpg' } } });
  assert.deepEqual(evil.mismatched, [KEY]);
  assert.equal(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(KEY), RUD3), null);
  db.close();
});
