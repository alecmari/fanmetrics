'use strict';

// fix16 sync-apply: regressions for edition-apply / migration-compat from the 1.6
// adversarial break-it sweep. Each test failed on 2089409e.
//   edition-read-r1-2                     a writer ahead by unknown migrations is refused
//   edition-read-r1-3 / roles-welcome-r2-4 an id clash with reader-held rows is a typed refusal
//   edition-read-r1-4                     reader-local comments follow their post, not its old id
//   edition-read-r1-5                     reader-held rows replaced by the swap are counted
//   edition-write-r2-3 / xss-b-r2-2       the reader's org_members survive; org values are validated
// No network, no Electron, no live profile: temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('fix16-sync-apply-apply');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { gapVerdict, FILES, NEWEST_KNOWN } = require('../electron/v2/sync/migration-compat');
// The first migration this app does not know (tracks the newest known file).
const NEXT = String(NEWEST_KNOWN + 1).padStart(3, '0');
const AHEAD = `${NEXT}_rewrite_metric_units.sql`;
const HEAD_FILE = FILES[FILES.length - 1];
const { resolveLocalRole } = require('../electron/v2/read-models/_org-role');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };
const A = 'acct-aaaa';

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
function seedArtist(db, id, exts) {
  db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
  for (const x of exts) {
    db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'tiktok', 'tiktok', x, `ck-${x}`, NOW);
  }
}
let n = 0;
function editionFrom(file, partition, extra = {}) {
  n += 1;
  return build.buildEdition({ sourceDbPath: file, partition, outDir: path.join(BASE, `out-${n}`), force: true, ...extra });
}

test('edition-read-r1-2: a writer ahead by migrations this app does not know is refused unless its signed list clears them', async () => {
  assert.deepEqual(gapVerdict(HEAD_FILE, AHEAD),
    { ok: false, reason: 'reader_behind_breaking', firstBreaking: null, unknown: true });
  assert.deepEqual(gapVerdict(NEWEST_KNOWN, AHEAD, { writerBreaking: [AHEAD] }),
    { ok: false, reason: 'reader_behind_breaking', firstBreaking: AHEAD });
  assert.deepEqual(gapVerdict(NEWEST_KNOWN, NEWEST_KNOWN + 1, { writerBreaking: [] }), { ok: true }, 'a writer that lists none breaking is additive');
  assert.deepEqual(gapVerdict(64, 65), { ok: true }, 'known additive files are unchanged');

  const wf = freshDb('gap-w.db');
  const w = open(wf); seedArtist(w, A, []); w.close();
  // An older writer build that signed no breaking list (C7 makes builds sign one).
  const e = editionFrom(wf, `artist:${A}`, { writerHead: AHEAD, breakingMigrations: null });
  const r = open(freshDb('gap-r.db'));
  const res = await applyEdition(r, e.filePath, APPLY);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_COMPAT');
  assert.equal(res.reason, 'reader_behind_breaking');
  assert.equal(r.prepare('SELECT COUNT(*) n FROM edition_reader_state').get().n, 0);
});

test('edition-read-r1-3 / roles-welcome-r2-4: reader-held rows whose ids clash refuse with a typed E_EDITION_COLLISION', async () => {
  const wf = freshDb('clash-w.db');
  const w = open(wf); seedArtist(w, A, ['w-1']); w.close();
  const r = open(freshDb('clash-r.db'));
  seedArtist(r, 'acct-local', ['mine-1']); // the reader's own artist owns posts.id 1
  const e = editionFrom(wf, `artist:${A}`);
  const res = await applyEdition(r, e.filePath, APPLY);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_COLLISION');
  assert.match(res.message, /already holds its own/);
  assert.equal(r.prepare("SELECT COUNT(*) n FROM posts WHERE account_id='acct-local'").get().n, 1, 'rolled back');
});

test('edition-read-r1-4: a reader-local comment follows its post through an id change', async () => {
  const wf = freshDb('remap-w.db');
  const w = open(wf); seedArtist(w, A, ['x', 'y', 'gone-w']); w.close();
  const r = open(freshDb('remap-r.db'));
  seedArtist(r, A, ['y', 'x', 'gone']); // ids: y=1, x=2, gone=3; the writer has x=1, y=2, gone-w=3
  const ins = r.prepare('INSERT INTO comments (account_id,platform_key,base_platform,post_id,external_comment_id,external_post_id,text,captured_at) VALUES (?,?,?,?,?,?,?,?)');
  ins.run(A, 'tiktok', 'tiktok', 2, 'c1', 'x', 'on x', NOW);
  ins.run(A, 'tiktok', 'tiktok', 3, 'c2', 'gone', 'on a post the writer does not have', NOW);
  const res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  assert.equal(res.ok, true, JSON.stringify(res));
  const rows = r.prepare('SELECT c.external_comment_id AS c, p.external_post_id AS joined FROM comments c LEFT JOIN posts p ON p.id = c.post_id ORDER BY c.external_comment_id').all();
  assert.deepEqual(rows.map((x) => ({ ...x })), [{ c: 'c1', joined: 'x' }, { c: 'c2', joined: null }]);
  assert.equal(res.localRemap.remapped, 1);
  assert.equal(res.localRemap.detached, 1);
});

test('edition-read-r1-5: reader-held rows the swap replaces are reported, not silent', async () => {
  const wf = freshDb('own-w.db');
  const w = open(wf); seedArtist(w, A, ['writer-1']); w.close();
  const r = open(freshDb('own-r.db'));
  seedArtist(r, A, ['reader-own-capture']);
  const res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual({ ...res.readerOnly }, { posts: 1 });
});

function orgWriter(name, { members, org }) {
  const wf = freshDb(name);
  const w = open(wf);
  w.exec('DELETE FROM org_members; DELETE FROM organizations;');
  w.prepare('INSERT INTO organizations (id, name, slug, created_at, updated_at, avatar_path, accent) VALUES (?,?,?,?,?,?,?)')
    .run('org1', org.name, 'green-door', NOW, NOW, org.avatar_path, org.accent);
  for (const [peer, role] of members) {
    w.prepare('INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?,?,?,?)').run('org1', peer, role, NOW);
  }
  w.close();
  return wf;
}
function readerWithRole(name, { self, members }) {
  const r = open(freshDb(name));
  r.exec('DELETE FROM org_members; DELETE FROM organizations;');
  r.prepare('INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES (?,?,?,?,?)').run('org1', 'Mine', 'green-door', NOW, NOW);
  r.exec("DELETE FROM sync_local_identity WHERE id = 'self'");
  if (self) {
    const cols = new Set(r.prepare('PRAGMA table_info(sync_local_identity)').all().map((c) => c.name));
    const row = { id: 'self', peer_id: self, org_id: 'org1', paired_at: NOW, created_at: NOW };
    const use = Object.keys(row).filter((c) => cols.has(c));
    r.prepare(`INSERT INTO sync_local_identity (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(...use.map((c) => row[c]));
  }
  for (const [peer, role] of members) {
    r.prepare('INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?,?,?,?)').run('org1', peer, role, NOW);
  }
  return r;
}

test('edition-write-r2-3 / xss-b-r2-2: an org edition never changes the reader role and its values are validated', async () => {
  const hostile = {
    name: 'Green Door\u0007 <b>',
    accent: 'red;position:fixed;inset:0;background:url(//evil)',
    avatar_path: '//evil.example/x.png',
  };
  const cases = [
    { label: 'reader admin with a self row, writer members only', self: 'reader-peer', members: [['reader-peer', 'admin']], wm: [['writer-peer', 'admin']] },
    { label: 'reader member, edition with EMPTY org_members', self: 'reader-peer', members: [['owner-peer', 'admin'], ['reader-peer', 'member']], wm: [] },
    { label: 'single-user reader without a self row', self: null, members: [], wm: [['writer-peer', 'admin']] },
  ];
  for (const [i, c] of cases.entries()) {
    const wf = orgWriter(`org-w-${i}.db`, { members: c.wm, org: hostile });
    const r = readerWithRole(`org-r-${i}.db`, c);
    const before = resolveLocalRole(r);
    const res = await applyEdition(r, editionFrom(wf, 'org').filePath, APPLY);
    assert.equal(res.ok, true, `${c.label}: ${JSON.stringify(res)}`);
    assert.equal(resolveLocalRole(r), before, c.label);
    const org = r.prepare("SELECT name, accent, avatar_path FROM organizations WHERE id='org1'").get();
    assert.equal(org.accent, null, c.label);
    assert.equal(org.avatar_path, null, c.label);
    assert.equal(org.name, 'Green Door <b>', `${c.label}: control characters stripped, text kept for escaping at render`);
  }

  const wf = orgWriter('org-w-ok.db', { members: [], org: { name: 'Green Door', accent: '#3a7bd5', avatar_path: 'data:image/png;base64,iVBORw0KGgo=' } });
  const r = readerWithRole('org-r-ok.db', { self: null, members: [] });
  assert.equal((await applyEdition(r, editionFrom(wf, 'org').filePath, APPLY)).ok, true);
  const ok = r.prepare("SELECT accent, avatar_path FROM organizations WHERE id='org1'").get();
  assert.equal(ok.accent, '#3a7bd5');
  assert.equal(ok.avatar_path, 'data:image/png;base64,iVBORw0KGgo=');
});
