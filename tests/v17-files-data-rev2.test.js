'use strict';

// 1.7 Files data layer, hardening round 2 (critic findings N1-N6 on team
// F-FI's revision 1), on a small SYNTHETIC database built by the real
// migration runner (no fixture copy). Every critic repro is an assertion here:
//   N1 another artist's EVENT on the removed artist's release blocks removal;
//      Move clears, counts and undoes it
//   N2 merge -> moved file attached to the target's release -> Undo refuses
//      (and merge -> delete -> purge -> Undo refuses); integrity() sees a
//      link across artists
//   N3 the 067 CHECK refuses every path the write model refuses
//   N4 undoMove never trusts a payload's links; guess confidence round-trips
//   N5 'v1.0' and 'v10' stay two tags     N6 intake daysLeft, missing artist
// Plus: purgeAccountData's typed refusal matches previewAccountRemoval, and a
// merged-away artist passes the removal guard.
// Every write-model call made through `WI` is followed by W.integrity().

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-rev2-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const store = require('../electron/store/accounts-store');
const tools = require('../electron/v2/write-models/artist-merge');
const { previewAccountRemoval, purgeAccountData } = require('../electron/v2/write-models/accounts');
const W = require('../electron/v2/write-models/files');
const RM = require('../electron/v2/read-models/files-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }, null, 2));
const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const T0 = '2026-10-01T12:00:00.000Z';
const DAY = 86400e3;
const at = (days) => ({ db, now: new Date(Date.parse(T0) + days * DAY).toISOString() });
const ctx = at(0);
const sha = (n) => n.toString(16).padStart(64, '0');
const blob = (n, extra = {}) => ({ sha256: sha(n), sizeBytes: 100 + n, mime: 'application/pdf', originalName: `f${n}.pdf`, storedPath: `aa/${sha(n)}`, ...extra });
const rows = (sql, ...b) => JSON.parse(JSON.stringify(db.prepare(sql).all(...b)));
const clean = () => assert.deepEqual(W.integrity({}, { db }).problems, []);

// The write model with the invariant checker run after every call.
const WI = new Proxy(W, {
  get(target, key) {
    const fn = target[key];
    if (typeof fn !== 'function' || key === 'integrity' || key === 'sniffMime' || key === 'normTag') return fn;
    return (...args) => {
      let out;
      try { out = fn(...args); } finally {
        const chk = W.integrity({}, { db });
        assert.deepEqual(chk.problems, [], `integrity after ${String(key)}`);
      }
      return out;
    };
  },
});

function insertRow(table, values) {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
  const row = { ...values };
  for (const c of cols) {
    if (Object.hasOwn(row, c.name) || !c.notnull || c.dflt_value != null || c.pk) continue;
    if (/_day$/.test(c.name)) row[c.name] = '2026-10-10';
    else if (/_at$/.test(c.name)) row[c.name] = T0;
    else row[c.name] = 'x';
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...names.map((n) => row[n]));
}
const release = (id, accountId, title) => insertRow('releases', { id, account_id: accountId, title, canonical_key: id, created_at: T0, updated_at: T0 });
const event = (id, accountId, extra = {}) => insertRow('events', { id, account_id: accountId, type: 'show', title: `Show ${id}`,
  starts_at: '2026-10-10T01:00:00.000Z', start_day: '2026-10-09', created_at: T0, updated_at: T0, ...extra });
// (the roster sync archives artists that are not on the roster, so every artist is a roster artist)
const artist = (id, name) => store.addAccount({ id, name, platforms: {} });

async function merge(fromId, toId) {
  const pv = tools.previewMergeArtists({ fromId, toId });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  const m = await tools.mergeArtists({ fromId, toId, planKey: pv.planKey });
  assert.equal(m.ok, true, JSON.stringify(m));
  clean();
  return m;
}

test('N1: another artist\'s event on the removed artist\'s release blocks removal; Move clears, counts and undoes it', async () => {
  await artist('n1-a', 'Artist A');
  await artist('n1-b', 'Artist B');
  release('n1-rel-a', 'n1-a', 'A Release');
  event('n1-ev-b', 'n1-b', { release_id: 'n1-rel-a' });

  const g = W.artistRemovalFileGuard({ accountId: 'n1-a' }, ctx);
  assert.deepEqual([g.blocked, g.events, g.eventsOnReleases], [true, 0, 1]);
  assert.equal(g.reason, 'This artist still has 1 other artist’s event attached to its releases. '
    + 'Move them to another artist (or to no artist) first, then remove the artist. Nothing was removed.');
  await assert.rejects(store.removeAccount('n1-a'), /1 other artist’s event attached to its releases/);
  assert.equal(rows("SELECT release_id FROM events WHERE id = 'n1-ev-b'")[0].release_id, 'n1-rel-a', 'the refusal changed nothing');

  const mv = WI.moveArtistContent({ fromAccountId: 'n1-a', toAccountId: null }, ctx);
  assert.equal(mv.releaseLinksCleared, 1, 'the cleared event link is counted');
  assert.equal(rows("SELECT release_id FROM events WHERE id = 'n1-ev-b'")[0].release_id, null);
  assert.equal(W.artistRemovalFileGuard({ accountId: 'n1-a' }, ctx).blocked, false);

  const u = WI.undoMove({ undo: mv.undo }, ctx);
  assert.deepEqual([u.events, u.changed, u.linksDropped], [1, 0, 0]);
  assert.deepEqual(rows("SELECT account_id, release_id FROM events WHERE id = 'n1-ev-b'"), [{ account_id: 'n1-b', release_id: 'n1-rel-a' }]);

  // Moved again and removed: B's event survives on B, unlinked, never silently.
  WI.moveArtistContent({ fromAccountId: 'n1-a', toAccountId: null }, ctx);
  await store.removeAccount('n1-a');
  assert.deepEqual(rows("SELECT account_id, release_id FROM events WHERE id = 'n1-ev-b'"), [{ account_id: 'n1-b', release_id: null }]);
});

test('N2: merge, then the moved file is attached to the target\'s own release -> Undo refuses', async () => {
  await artist('n2-m', 'Merge From');
  await artist('n2-b', 'Merge To');
  release('n2-rel-b', 'n2-b', 'B Release');
  const x = WI.addItem(blob(500, { type: 'doc', accountId: 'n2-m' }), ctx).itemId;
  const m = await merge('n2-m', 'n2-b');
  WI.attachItem({ id: x, releaseId: 'n2-rel-b' }, ctx);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, false, JSON.stringify(u));
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('file_items'), JSON.stringify(u));
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', x), [{ account_id: 'n2-b', release_id: 'n2-rel-b' }]);
  clean();

  // Detaching again makes Undo exact, and it goes through.
  WI.detachItem({ id: x, from: 'release' }, ctx);
  const u2 = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u2.ok, true, JSON.stringify(u2));
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', x), [{ account_id: 'n2-m', release_id: null }]);
  clean();
});

test('N2: a moved file still on a MOVED release does not block Undo; merge -> delete -> purge -> Undo refuses', async () => {
  await artist('n2b-m', 'Merge From 2');
  await artist('n2b-b', 'Merge To 2');
  release('n2b-rel-m', 'n2b-m', 'M Release');
  const y = WI.addItem(blob(510, { type: 'cover', accountId: 'n2b-m', releaseId: 'n2b-rel-m' }), ctx).itemId;
  const m = await merge('n2b-m', 'n2b-b');
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', y), [{ account_id: 'n2b-m', release_id: 'n2b-rel-m' }]);
  clean();

  const m2 = await merge('n2b-m', 'n2b-b');
  WI.softDelete({ ids: [y] }, ctx);
  const p = WI.purgeDue({}, at(31));
  assert.equal(p.purgedItems, 1);
  const u2 = await tools.undoArtistTool({ undoToken: m2.undoToken });
  assert.equal(u2.ok, false, JSON.stringify(u2));
  assert.equal(u2.code, 'changed-since');
  clean();
});

test('N2: integrity() reports a file linked across artists', async () => {
  await artist('n2c-a', 'Cross A');
  await artist('n2c-b', 'Cross B');
  release('n2c-rel-b', 'n2c-b', 'B Release');
  event('n2c-ev-b', 'n2c-b');
  const z = WI.addItem(blob(520, { type: 'doc', accountId: 'n2c-a' }), ctx).itemId;
  db.prepare("UPDATE file_items SET release_id = 'n2c-rel-b', event_id = 'n2c-ev-b' WHERE id = ?").run(z);
  assert.deepEqual(W.integrity({}, ctx).problems, [{ code: 'link-crosses-artist', id: z }, { code: 'link-crosses-artist', id: z }]);
  db.prepare('UPDATE file_items SET account_id = NULL WHERE id = ?').run(z);
  clean(); // a no-artist file on a release is allowed ("no artist" chosen by hand)
  db.prepare('UPDATE file_items SET release_id = NULL, event_id = NULL WHERE id = ?').run(z);
});

test('N3: the 067 CHECK refuses every path the write model refuses', () => {
  const bad = ['.', './', './x', 'aa/', 'aa//b', 'a/./b', 'a/../b', '/abs', '~/x', 'a/~b', 'a/b./c', 'a/b\u0001c', 'a/ b', 'a /b',
    ' aa', 'aa ', 'aa\\b', 'a/.hidden', 'x.', 'a\u007Fb', 'a\tb'];
  let n = 600;
  for (const p of bad) {
    assert.throws(() => W.addItem(blob(n, { storedPath: p }), ctx), /Stored path/, `JS ${JSON.stringify(p)}`);
    assert.throws(() => db.prepare('INSERT INTO files (sha256, size_bytes, mime, original_name, stored_path, created_at) VALUES (?, 1, ?, ?, ?, ?)')
      .run(sha(n), 'x', 'x', p, T0), /CHECK constraint failed/, `SQL files ${JSON.stringify(p)}`);
    assert.throws(() => db.prepare("INSERT INTO intake_queue (id, staged_path, original_name, created_at, expires_at) VALUES (?, ?, 'x', ?, ?)")
      .run(`q-${n}`, p, T0, T0), /CHECK constraint failed/, `SQL intake ${JSON.stringify(p)}`);
    n += 1;
  }
  // Real names pass both: dots inside, Unicode, spaces inside a segment.
  for (const good of ['ab/a..b', 'ab/Café Demo v1.0.pdf', 'ab/a~b', 'ab/x.y/z']) {
    db.prepare('INSERT INTO files (sha256, size_bytes, mime, original_name, stored_path, created_at) VALUES (?, 1, ?, ?, ?, ?)')
      .run(sha(n), 'x', 'x', good, T0);
    assert.doesNotThrow(() => W.stageIntake({ stagedPath: good, originalName: 'x' }, ctx), good);
    db.prepare('DELETE FROM files WHERE sha256 = ?').run(sha(n));
    n += 1;
  }
});

test('N4: undoMove drops a forged link across artists and restores guess confidence', async () => {
  await artist('n4-b', 'Artist B4');
  await artist('n4-c', 'Artist C4');
  release('n4-rel-b', 'n4-b', 'B4 Release');
  const z = WI.addItem(blob(700, { type: 'doc', accountId: 'n4-c' }), ctx).itemId;
  const m = WI.moveItems({ ids: [z], accountId: 'n4-b' }, ctx);
  const forged = { ...m.undo, items: m.undo.items.map((r) => ({ ...r, releaseId: 'n4-rel-b' })) };
  const u = WI.undoMove({ undo: forged }, ctx);
  assert.deepEqual([u.restored, u.linksDropped], [1, 1]);
  assert.deepEqual(rows('SELECT account_id, release_id FROM file_items WHERE id = ?', z), [{ account_id: 'n4-c', release_id: null }]);

  const g = WI.addItem(blob(701, { type: 'doc', accountId: 'n4-c', guessConfidence: 0.3 }), ctx).itemId;
  assert.ok(RM.listFiles({ view: 'needs_attention' }, ctx).items.some((i) => i.id === g));
  const m2 = WI.moveItems({ ids: [g], accountId: 'n4-b' }, ctx);
  assert.equal(rows('SELECT guess_confidence FROM file_items WHERE id = ?', g)[0].guess_confidence, null);
  WI.undoMove({ undo: m2.undo }, ctx);
  assert.equal(rows('SELECT guess_confidence FROM file_items WHERE id = ?', g)[0].guess_confidence, 0.3);
  assert.ok(RM.listFiles({ view: 'needs_attention' }, ctx).items.some((i) => i.id === g), 'back in Needs attention after Undo');
  assert.throws(() => WI.undoMove({ undo: { ...m2.undo, items: [{ ...m2.undo.items[0], after: 'n4-c', guessConfidence: 7 }] } }, ctx),
    /Invalid guess confidence/);
});

test('N5: version-style tags stay apart; "Press kit" still equals "press.kit"', () => {
  assert.notEqual(W.normTag('v1.0'), W.normTag('V10'));
  assert.notEqual(W.normTag('1.2'), W.normTag('12'));
  assert.equal(W.normTag('Press kit'), W.normTag('press.kit'));
  assert.equal(W.normTag('Press_Kit'), W.normTag('press-kit'));
  const id = WI.addItem(blob(800, { type: 'doc' }), ctx).itemId;
  const a = WI.tagItem({ itemId: id, name: 'v1.0' }, ctx).tag;
  const b = WI.tagItem({ itemId: id, name: 'V10' }, ctx).tag;
  assert.notEqual(a.id, b.id);
  assert.equal(b.merged, false);
});

test('N6: intake daysLeft never exceeds 7; a missing artist is flagged in facets', () => {
  const q = WI.stageIntake({ stagedPath: 'staging/n6', originalName: 'n6.pdf' }, at(10));
  assert.deepEqual(RM.listIntake({}, ctx).rows.filter((r) => r.id === q.id).map((r) => r.daysLeft), [7]);
  WI.resolveIntake({ id: q.id, status: 'discarded' }, ctx);

  insertRow('accounts', { id: 'n6-x', name: 'Gone', created_at: T0, updated_at: T0 });
  const id = WI.addItem(blob(900, { type: 'doc', accountId: 'n6-x' }), ctx).itemId;
  db.exec('PRAGMA foreign_keys = OFF');
  try { db.prepare("DELETE FROM accounts WHERE id = 'n6-x'").run(); } finally { db.exec('PRAGMA foreign_keys = ON'); }
  const b = RM.facets({}, ctx).byArtist.find((r) => r.accountId === 'n6-x');
  assert.deepEqual(b, { accountId: 'n6-x', name: null, removed: false, missing: true, org: false, count: 1 });
  assert.equal(RM.facets({}, ctx).byArtist.find((r) => r.accountId == null)?.missing ?? false, false);
  db.prepare('DELETE FROM file_items WHERE id = ?').run(id);
  db.prepare('DELETE FROM files WHERE sha256 = ?').run(sha(900));
});

test('typed refusal: purgeAccountData and removeAccount carry the same blockedBy as previewAccountRemoval', async () => {
  await artist('tr-a', 'Typed A');
  WI.addItem(blob(1000, { type: 'doc', accountId: 'tr-a' }), ctx);
  const pv = previewAccountRemoval({ accountId: 'tr-a' }).blockedBy;
  const p = purgeAccountData({ accountId: 'tr-a' });
  assert.deepEqual([p.ok, p.reason, p.error], [false, 'has-content', pv.reason]);
  assert.deepEqual(p.blockedBy, pv);
  await assert.rejects(store.removeAccount('tr-a'), (err) => {
    assert.equal(err.code, 'has-content');
    assert.deepEqual(err.blockedBy, pv);
    assert.equal(err.message, pv.reason);
    return true;
  });
});

test('merge, then the merged-away artist passes the removal guard', async () => {
  await artist('mr-a', 'Merged Away');
  await artist('mr-b', 'Survivor');
  release('mr-rel-a', 'mr-a', 'A Release');
  event('mr-ev-a', 'mr-a', { release_id: 'mr-rel-a' });
  const f = WI.addItem(blob(1100, { type: 'cover', accountId: 'mr-a', releaseId: 'mr-rel-a', eventId: 'mr-ev-a' }), ctx).itemId;
  WI.addVersion({ itemId: f, ...blob(1101) }, ctx);
  await merge('mr-a', 'mr-b');
  const g = W.artistRemovalFileGuard({ accountId: 'mr-a' }, ctx);
  assert.equal(g.blocked, false, JSON.stringify(g));
  assert.equal(previewAccountRemoval({ accountId: 'mr-a' }).blockedBy, null);
  assert.equal(purgeAccountData({ accountId: 'mr-a' }).ok, true);
  assert.deepEqual(rows('SELECT account_id, release_id, event_id FROM file_items WHERE id = ?', f),
    [{ account_id: 'mr-b', release_id: 'mr-rel-a', event_id: 'mr-ev-a' }], 'the file, its release and its event all moved together');
  clean();
});
