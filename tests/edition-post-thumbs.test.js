'use strict';

// Post thumbnails ride beside the release covers: signed in the manifest (not in
// the data content hash), windowed to recent posts, budgeted newest-first,
// verified by the reader, and pruned from Storage when they age out.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('edition-post-thumbs');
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
const daysAgo = (n) => new Date(Date.parse(NOW) - n * 86400000).toISOString();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const jpg = (n = 256) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(n)]);
const REL_URL = 'https://x.test/release.jpg';
const url = (i) => `https://cdn.test/post-${i}.jpg`;

const file = path.join(BASE, 'w.sqlite');
bootstrap(file);
closeDatabase();
const UD = path.join(BASE, 'ud');
const small = path.join(UD, coverProtocol.SMALL_DIR);
fs.mkdirSync(small, { recursive: true });
const hold = (u, bytes) => fs.writeFileSync(path.join(small, `${coverProtocol.coverKey(u)}.jpg`), bytes);

const bytesOf = {};
{
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'A', NOW, NOW);
  db.prepare("INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at, payload_json) VALUES ('r1','a1','T','k',?,?,?)")
    .run(NOW, NOW, JSON.stringify({ artworkUrl: REL_URL }));
  const add = (i, ageDays) => db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, published_at, payload_json)
    VALUES ('a1','tiktok','tiktok',?,?,?,?,?)`).run(`p${i}`, `ck${i}`, daysAgo(ageDays), daysAgo(ageDays), JSON.stringify({ cover: url(i) }));
  add(1, 5); add(2, 30); add(3, 119); add(4, 400); add(5, 10); // 4 is outside the window; 5 has no local file
  db.close();
  bytesOf.rel = jpg(); hold(REL_URL, bytesOf.rel);
  for (const i of [1, 2, 3, 4]) { bytesOf[i] = jpg(); hold(url(i), bytesOf[i]); }
}

function makeRelay() {
  const objects = new Map();
  return {
    objects,
    storage: {
      list: async () => [...objects.keys()].map((name) => ({ name })),
      upload: async (_b, p, bytes) => { objects.set(p.split('/').pop(), Buffer.from(bytes)); },
      download: async (_b, p) => objects.get(p.split('/').pop()),
      remove: async (_b, ps) => { for (const p of ps) objects.delete(p.split('/').pop()); },
    },
  };
}
const key = (i) => coverProtocol.coverKey(url(i));
const relKey = coverProtocol.coverKey(REL_URL);
const buildOnce = (extra) => build.buildEdition({ sourceDbPath: file, partition: 'artist:a1', outDir: path.join(BASE, 'out'), coverDir: UD, now: NOW, ...extra });

test('only recent posts the writer already holds are selected; manifest signs them', () => {
  const ed = buildOnce();
  const m = ed.manifest.covers;
  assert.deepEqual(Object.keys(m).sort(), [relKey, key(1), key(2), key(3)].sort(), 'window + local-only: 4 (old) and 5 (not held) are out');
  assert.equal(m[key(2)].sha256, sha(bytesOf[2]));
});

test('post thumbnails round-trip and verify; tampered bytes are refused', async () => {
  const relay = makeRelay();
  const db = new DatabaseSync(file, { readOnly: true });
  const args = { relay, db, userDataDir: UD, orgId: 'o', scopeId: 's', accountId: 'a1', now: NOW };
  const pub = await covers.publishCovers(args);
  assert.equal(pub.postThumbs.count, 3);
  assert.equal(pub.uploaded.length, 4);
  const signed = buildOnce().manifest.covers;

  const RUD = path.join(BASE, 'rud');
  const rr = await covers.receiveCovers({ ...args, userDataDir: RUD, expected: signed });
  assert.deepEqual(rr.downloaded.sort(), [relKey, key(1), key(2), key(3)].sort());
  assert.ok(fs.readFileSync(path.join(RUD, coverProtocol.SMALL_DIR, `${key(1)}.jpg`)).equals(bytesOf[1]));
  assert.equal(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key(4)), RUD), null, 'out-of-window thumbnail never travels');

  relay.objects.set(`${key(2)}-${sha(bytesOf[2]).slice(0, 16)}.jpg`, jpg());
  const RUD2 = path.join(BASE, 'rud2');
  const evil = await covers.receiveCovers({ ...args, userDataDir: RUD2, expected: signed });
  assert.deepEqual(evil.mismatched, [key(2)]);
  assert.equal(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key(2)), RUD2), null);
  db.close();
});

test('the byte budget holds, newest first, and skips are reported', () => {
  const db = new DatabaseSync(file, { readOnly: true });
  const one = bytesOf[1].length;
  const sel = covers.selectPostThumbs({ db, accountId: 'a1', userDataDir: UD, now: NOW, budgetBytes: one * 2 + 1, exclude: new Set([relKey]) });
  assert.deepEqual(sel.entries.map((e) => e.key), [key(1), key(2)], 'newest two fit');
  assert.ok(sel.totalBytes <= one * 2 + 1);
  assert.ok(sel.skipped.some((s) => s.key === key(3) && s.reason === 'budget'));
  assert.ok(sel.skipped.some((s) => s.key === coverProtocol.coverKey(url(5)) && s.reason === 'no-local'));
  db.close();
});

test('thumbnails that age out are pruned from Storage; release covers never are', async () => {
  const relay = makeRelay();
  const db = new DatabaseSync(file, { readOnly: true });
  const args = { relay, db, userDataDir: UD, orgId: 'o', scopeId: 's', accountId: 'a1' };
  await covers.publishCovers({ ...args, now: NOW });
  assert.equal(relay.objects.size, 4);
  // 100 days later only post 1..3 are older than 120d -> all fall out of the window.
  const later = new Date(Date.parse(NOW) + 130 * 86400000).toISOString();
  const r = await covers.publishCovers({ ...args, now: later });
  assert.equal(r.postThumbs.count, 0);
  assert.equal(r.postThumbs.pruned, 3);
  assert.deepEqual([...relay.objects.keys()].map((n) => n.slice(0, 40)), [relKey], 'only the release cover remains');
  db.close();
});

test('data content hash is unchanged when only thumbnails change', () => {
  const first = buildOnce();
  hold(url(1), jpg()); // thumbnail bytes changed
  fs.rmSync(path.join(small, `${key(2)}.jpg`)); // and another pruned locally
  const second = buildOnce();
  assert.notDeepEqual(first.manifest.covers[key(1)], second.manifest.covers[key(1)]);
  assert.ok(first.manifest.content_hash && /^[0-9a-f]{64}$/.test(first.manifest.content_hash));
  assert.equal(first.manifest.content_hash, second.manifest.content_hash);
});
