'use strict';

// fix16 FU-APPLY rev 3 (critic3 C3-1): a post the writer moves to another
// artist (a move, a merge, an Undo) keeps every row the reader owns on it, in
// EVERY order the reader receives the editions in:
//   - B before A: B's apply claims the post from A's older copy (ids kept);
//   - A before B: A's apply no longer holds the post. Its LOCAL_ONLY rows
//     (comments, thumbnails, analyses, journal notes) and the reader's own
//     dismissals on moved pitch events are PARKED, never deleted, and B's apply
//     re-points them;
//   - a merge whose org edition drops A before B's edition arrives: the same.
// A parked row is never adopted by a different post that takes its old id.
// No network, no Electron, no live profile: temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('fix16-fu-apply-park');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition, dropArtistPartitions, keptLocalRows } = require('../electron/v2/sync/edition-apply');

const NOW = '2026-09-30T00:00:00Z';
const CLAIM = { applyRoster: false, applySettings: false, claimMovedRows: true };
const A = 'acct-a';
const B = 'acct-b';
const C = 'acct-c';

function freshDb(name) { const f = path.join(BASE, name); bootstrap(f); closeDatabase(); return f; }
function open(f) { const d = new DatabaseSync(f); d.exec('PRAGMA foreign_keys = ON'); return d; }
let n = 0;
// Format 1 (the whole-artist base path these parking pins are about): under
// format 2 pitch events travel in the per-artist 'pitches' service partition
// (owner ruling 2026-10-19), not in the base edition.
function edition(file, partition, now, minSeq) {
  n += 1;
  return build.buildEdition({ sourceDbPath: file, partition, outDir: path.join(BASE, `out-${n}`), force: true, now, format: 1, ...(minSeq ? { minSeq } : {}) });
}
function artist(db, id) { db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW); }
function post(db, acct, ext) {
  return Number(db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW).lastInsertRowid);
}
// The writer's merge journal entry, as artist-merge.js _applyPlan writes it
// (data_change_log, table 'tool', row '@meta', column 'plan'); undone with the
// '<change>_undo' @meta 'undo' row. The org edition's merges list comes from it.
let mergeN = 0;
function journalMerge(db, fromId, toId) {
  const change = `tool_merge:t${++mergeN}`;
  db.prepare("INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at) VALUES (?, 'tool', '@meta', 'plan', NULL, ?, ?)")
    .run(change, JSON.stringify({ kind: 'merge', fromId, toId, fromName: fromId, toName: toId }), NOW);
  return change;
}
function journalUndo(db, change) {
  db.prepare("INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at) VALUES (?, 'tool', '@meta', 'undo', NULL, '{}', ?)")
    .run(`${change}_undo`, NOW);
}
function pitchEvent(db, acct, id) {
  db.prepare('INSERT INTO pitch_status_events (id,account_id,platform_key,track_title,playlist_name,curator_name,old_status,new_status,occurred_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, acct, 'groover', 'Song', 'List', 'Cur', 'pending', 'accepted', '2026-09-20T00:00:00Z');
}

// The reader's own rows on post p, plus its dismissal of pitch event ev1.
function addReaderRows(r, p) {
  r.prepare("INSERT INTO comments (account_id,platform_key,base_platform,post_id,external_comment_id,external_post_id,text,captured_at) VALUES (?,'tiktok','tiktok',?,'c1','mv','hi',?)").run(A, p, NOW);
  r.prepare("INSERT INTO post_visual_assets (post_id,asset_type,mime_type,byte_size,bytes,source) VALUES (?,'thumb','image/png',1,x'00','local')").run(p);
  r.prepare("INSERT INTO creative_post_analyses (id,post_id,account_id,provider,mode,status,created_at,updated_at) VALUES ('an1',?,?,'local','quick','done',?,?)").run(p, A, NOW, NOW);
  r.prepare("INSERT INTO journal_notes (id,account_id,scope_type,scope_ref,body,created_at,updated_at) VALUES ('n1',?,'post',?,'about this post',?,?)").run(A, String(p), NOW, NOW);
  r.prepare("UPDATE pitch_status_events SET acknowledged_at = '2026-09-29T00:00:00Z', seen = 1 WHERE id = 'ev1'").run();
}
const LOCAL = [
  ['comments', 'id'], ['post_visual_assets', 'post_id, asset_type'], ['creative_post_analyses', 'id'], ['journal_notes', 'id'],
];
function readerRows(r) {
  const out = {};
  for (const [t, order] of LOCAL) out[t] = r.prepare(`SELECT * FROM ${t} ORDER BY ${order}`).all().map((x) => JSON.stringify({ ...x }));
  out.ev1 = { ...r.prepare("SELECT acknowledged_at, seen FROM pitch_status_events WHERE id = 'ev1'").get() };
  return out;
}
function noParkedLeft(r) {
  for (const row of r.prepare('SELECT partition, as_of_json FROM edition_reader_state').all()) {
    assert.equal(Object.hasOwn(JSON.parse(row.as_of_json || '{}'), '__parked'), false, `${row.partition} still holds parked rows`);
  }
}

function writerWithMove() {
  const wf = freshDb(`w-${++n}.db`);
  const w = open(wf);
  artist(w, A); artist(w, B);
  const p = post(w, A, 'mv'); post(w, B, 'stay');
  pitchEvent(w, A, 'ev1');
  return { wf, w, p };
}

for (const order of ['BA', 'AB']) {
  test(`C3-1: a moved post keeps every LOCAL_ONLY row and the reader's dismissals, ${order === 'BA' ? 'B before A' : 'A before B'}`, async () => {
    const { wf, w, p } = writerWithMove();
    const rf = freshDb(`r-${order}.db`);
    let r = open(rf);
    assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
    assert.equal((await applyEdition(r, edition(wf, `artist:${B}`, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
    addReaderRows(r, p);
    const before = readerRows(r);
    w.prepare('UPDATE posts SET account_id = ? WHERE id = ?').run(B, p);
    w.prepare("UPDATE pitch_status_events SET account_id = ? WHERE id = 'ev1'").run(B);
    const a2 = edition(wf, `artist:${A}`, '2026-09-30T02:00:00.000Z', 2);
    const b2 = edition(wf, `artist:${B}`, '2026-09-30T02:00:00.000Z', 2);
    for (const e of order === 'BA' ? [b2, a2] : [a2, b2]) {
      const x = await applyEdition(r, e.filePath, CLAIM);
      assert.equal(x.ok, true, `${e.manifest.partition}: ${x.code} ${x.message}`);
      assert.equal(x.localRemap.removed, 0, 'nothing of the reader\'s is deleted');
      r.close(); r = open(rf); // a quit between the two applies
    }
    assert.deepEqual(readerRows(r), before, 'the reader\'s rows are byte-identical');
    assert.equal(r.prepare('SELECT account_id FROM posts WHERE id = ?').get(p).account_id, B);
    assert.deepEqual(r.prepare('PRAGMA foreign_key_check').all(), []);
    noParkedLeft(r);
    r.close(); w.close();
  });
}

for (const order of ['org first', 'B first']) {
  test(`C3-1: a merge takes the artist off the team (${order}); its post's rows follow the post`, async () => {
    const { wf, w, p } = writerWithMove();
    const rf = freshDb(`rm-${n}.db`);
    const r = open(rf);
    for (const part of ['org', `artist:${A}`, `artist:${B}`]) {
      const x = await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM);
      assert.equal(x.ok, true, `${part}: ${x.code} ${x.message}`);
    }
    addReaderRows(r, p);
    const before = readerRows(r);
    // The merge: A's post and pitch event go to B, and A leaves the team.
    w.prepare('UPDATE posts SET account_id = ? WHERE id = ?').run(B, p);
    w.prepare("UPDATE pitch_status_events SET account_id = ? WHERE id = 'ev1'").run(B);
    w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A);
    journalMerge(w, A, B);
    const org2 = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
    const b2 = edition(wf, `artist:${B}`, '2026-09-30T02:00:00.000Z', 2);
    for (const e of order === 'org first' ? [org2, b2] : [b2, org2]) {
      const x = await applyEdition(r, e.filePath, CLAIM);
      assert.equal(x.ok, true, `${e.manifest.partition}: ${x.code} ${x.message}`);
    }
    assert.equal(r.prepare("SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition = 'artist:acct-a'").get().n, 0, 'A left the team');
    assert.deepEqual(readerRows(r), before, 'the reader\'s rows are byte-identical');
    // The rows still name artist A, whose accounts row left with it: kept and
    // reported as before (keptLocalRows). Every link to a post holds.
    assert.deepEqual(r.prepare('PRAGMA foreign_key_check').all().filter((v) => v.parent !== 'accounts'), []);
    noParkedLeft(r);
    r.close(); w.close();
  });
}

test('C3-1: a parked row is kept and never adopted by a different post that takes its old id', async () => {
  const wf = freshDb('w-reuse.db');
  const w = open(wf);
  artist(w, A);
  post(w, A, 'keep');
  const p = post(w, A, 'mv'); // the newest id, so the writer's next post reuses it
  const rf = freshDb('r-reuse.db');
  const r = open(rf);
  assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  r.prepare("INSERT INTO comments (account_id,platform_key,base_platform,post_id,external_comment_id,external_post_id,text,captured_at) VALUES (?,'tiktok','tiktok',?,'c1','mv','hi',?)").run(A, p, NOW);
  r.prepare("INSERT INTO post_visual_assets (post_id,asset_type,mime_type,byte_size,bytes,source) VALUES (?,'thumb','image/png',1,x'00','local')").run(p);
  w.prepare('DELETE FROM posts WHERE id = ?').run(p);
  assert.equal(post(w, A, 'other'), p, 'the writer reused the id');
  const x = await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM);
  assert.equal(x.ok, true, x.message);
  assert.equal(x.localRemap.parked, 2);
  assert.equal(x.localRemap.removed, 0);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 1, 'the thumbnail is kept');
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(p).n, 0, 'not on the post that took the id');
  assert.equal(r.prepare("SELECT post_id FROM comments WHERE external_comment_id = 'c1'").get().post_id, null, 'the comment is kept, unlinked');
  // A later apply still does not adopt it.
  w.prepare("UPDATE posts SET caption = 'x' WHERE id = ?").run(p);
  assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T03:00:00.000Z', 3).filePath, CLAIM)).ok, true);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(p).n, 0);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 1);
  assert.equal(r.prepare("SELECT post_id FROM comments WHERE external_comment_id = 'c1'").get().post_id, null);
  r.close(); w.close();
});

test('C3-1: an apply that rolls back parks nothing', async () => {
  const { wf, w, p } = writerWithMove();
  const rf = freshDb('r-rollback.db');
  const r = open(rf);
  assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  addReaderRows(r, p);
  const before = readerRows(r);
  w.prepare('UPDATE posts SET account_id = ? WHERE id = ?').run(B, p);
  const x = await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T02:00:00.000Z', 2).filePath, {
    ...CLAIM, onBeforeCommit() { throw Object.assign(new Error('quit'), { code: 'E_EDITION_TEST' }); },
  });
  assert.equal(x.ok, false);
  assert.deepEqual(readerRows(r), before);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM posts WHERE id = ?').get(p).n, 1);
  noParkedLeft(r);
  r.close(); w.close();
});

// apply2 (critic M1): the same post saved under both artists. The merge folds
// A's copy onto B's twin (re-points the writer's rows to it, drops A's copy for
// good), so A's id never comes back: the reader's rows go to the twin, filed
// under the twin's artist, in both orders.
function twinPost(db, acct, ext) {
  return Number(db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}-${acct}`, NOW).lastInsertRowid);
}
function onPost(r) {
  return {
    comment: { ...r.prepare("SELECT account_id, platform_key, post_id FROM comments WHERE external_comment_id = 'c1'").get() },
    thumb: r.prepare('SELECT post_id FROM post_visual_assets').all().map((x) => x.post_id),
    analysis: r.prepare("SELECT post_id FROM creative_post_analyses WHERE id = 'an1'").get().post_id,
    note: { ...r.prepare("SELECT account_id, scope_type, scope_ref, body FROM journal_notes WHERE id = 'n1'").get() },
  };
}
for (const order of ['org first', 'B first']) {
  test(`apply2 M1: a merge that folds A's post onto B's twin moves the reader's rows to the twin (${order})`, async () => {
    const wf = freshDb(`w-fold-${n}.db`);
    const w = open(wf);
    artist(w, A); artist(w, B);
    const pa = twinPost(w, A, 'mv');
    const pb = twinPost(w, B, 'mv');
    pitchEvent(w, A, 'ev1');
    const rf = freshDb(`r-fold-${n}.db`);
    let r = open(rf);
    for (const part of ['org', `artist:${A}`, `artist:${B}`]) {
      const x = await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM);
      assert.equal(x.ok, true, `${part}: ${x.code} ${x.message}`);
    }
    addReaderRows(r, pa);
    // The fold: A's copy is dropped, A leaves the team, B's twin is touched.
    w.prepare('DELETE FROM posts WHERE id = ?').run(pa);
    w.prepare("UPDATE pitch_status_events SET account_id = ? WHERE id = 'ev1'").run(B);
    w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A);
    journalMerge(w, A, B);
    w.prepare("UPDATE posts SET caption = 'touch' WHERE id = ?").run(pb);
    const org2 = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
    const b2 = edition(wf, `artist:${B}`, '2026-09-30T02:00:00.000Z', 2);
    for (const e of order === 'org first' ? [org2, b2] : [b2, org2]) {
      const x = await applyEdition(r, e.filePath, CLAIM);
      assert.equal(x.ok, true, `${e.manifest.partition}: ${x.code} ${x.message}`);
      r.close(); r = open(rf); // a quit between the two applies
    }
    assert.deepEqual(onPost(r), {
      comment: { account_id: B, platform_key: 'tiktok', post_id: pb },
      thumb: [pb],
      analysis: pb,
      note: { account_id: B, scope_type: 'post', scope_ref: String(pb), body: 'about this post' },
    });
    assert.deepEqual({ ...r.prepare("SELECT account_id, acknowledged_at, seen FROM pitch_status_events WHERE id = 'ev1'").get() },
      { account_id: B, acknowledged_at: '2026-09-29T00:00:00Z', seen: 1 }, 'the dismissal moved with its event');
    assert.deepEqual(r.prepare('PRAGMA foreign_key_check').all().filter((v) => v.parent !== 'accounts'), []);
    noParkedLeft(r);
    r.close(); w.close();
  });
}

// apply2 c2-M1: the twin is looked for in the merge TARGET only. Two copies of
// the post there (two slots of one platform): no telling which one the writer
// folded onto, so the rows stay parked (kept), on neither.
test('apply2 M1: two twins in the merge target: the rows stay parked (kept), on neither', async () => {
  const wf = freshDb('w-fold2.db');
  const w = open(wf);
  artist(w, A); artist(w, B);
  const pa = twinPost(w, A, 'mv');
  const pb = twinPost(w, B, 'mv');
  const pb2 = Number(w.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run(B, 'tiktok_2', 'tiktok', 'mv', 'ck-mv-b2', NOW).lastInsertRowid);
  pitchEvent(w, A, 'ev1');
  const rf = freshDb('r-fold2.db');
  const r = open(rf);
  for (const part of ['org', `artist:${A}`, `artist:${B}`]) {
    assert.equal((await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  }
  addReaderRows(r, pa);
  w.prepare('DELETE FROM posts WHERE id = ?').run(pa);
  w.prepare("UPDATE pitch_status_events SET account_id = ? WHERE id = 'ev1'").run(B);
  w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A);
  journalMerge(w, A, B);
  for (const part of ['org', `artist:${B}`]) {
    const x = await applyEdition(r, edition(wf, part, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM);
    assert.equal(x.ok, true, `${part}: ${x.code} ${x.message}`);
  }
  const got = onPost(r);
  assert.equal(got.comment.post_id, null, 'the comment is kept, unlinked');
  assert.deepEqual(got.thumb.length, 1, 'the thumbnail is kept');
  assert.ok(got.thumb[0] < 0 && got.analysis < 0, 'parked, on no post');
  assert.equal(got.note.scope_type, 'artist');
  for (const id of [pb, pb2]) assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(id).n, 0);
  const org = JSON.parse(r.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition = 'org'").get().as_of_json);
  assert.equal(org.__parked.length, 4, 'still recorded on the org row');
  r.close(); w.close();
});

test('apply2 M1: a plain move never uses a twin: A before B, another artist\'s copy of the post does not adopt the rows', async () => {
  const wf = freshDb('w-notwin.db');
  const w = open(wf);
  artist(w, A); artist(w, B); artist(w, C);
  const p = twinPost(w, A, 'mv');
  twinPost(w, B, 'stay');
  const pc = twinPost(w, C, 'mv');
  pitchEvent(w, A, 'ev1');
  const rf = freshDb('r-notwin.db');
  const r = open(rf);
  for (const part of ['org', `artist:${A}`, `artist:${B}`, `artist:${C}`]) {
    assert.equal((await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  }
  addReaderRows(r, p);
  const before = readerRows(r);
  w.prepare('UPDATE posts SET account_id = ? WHERE id = ?').run(B, p);
  assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM)).ok, true);
  w.prepare("UPDATE posts SET caption = 'touch' WHERE id = ?").run(pc);
  assert.equal((await applyEdition(r, edition(wf, `artist:${C}`, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM)).ok, true);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(pc).n, 0, 'C\'s copy adopts nothing');
  assert.equal((await applyEdition(r, edition(wf, `artist:${B}`, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM)).ok, true);
  assert.deepEqual(readerRows(r), before, 'back on the moved post, byte-identical');
  noParkedLeft(r);
  r.close(); w.close();
});

// apply2 (critic L1, c2-L1): artists applied before any org edition, then
// dropped (an org switch). No row can hold parked records, but the rows are
// still parked, never left on their old ids: the next apply that brings a post
// with that id back would take a row naming a missing parent for a dangling one
// and delete the NOT NULL ones (analyses, thumbnails). Kept through the drop AND
// the later apply, and reported (keptLocalRows).
function rowCounts(r) {
  const out = {};
  for (const [t] of LOCAL) out[t] = r.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  out.bodies = r.prepare('SELECT body FROM journal_notes').all().map((x) => x.body);
  out.texts = r.prepare('SELECT text FROM comments').all().map((x) => x.text);
  return out;
}
test('apply2 L1: artists dropped with no org row keep every reader row, through the drop and the next apply of the artist', async () => {
  const { wf, w, p } = writerWithMove();
  const rf = freshDb('r-noorg.db');
  const r = open(rf);
  for (const part of [`artist:${A}`, `artist:${B}`]) {
    assert.equal((await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  }
  addReaderRows(r, p);
  const before = rowCounts(r);
  const dropped = dropArtistPartitions(r, { setTeam: null });
  assert.deepEqual(dropped.sort(), [`artist:${A}`, `artist:${B}`]);
  assert.deepEqual(rowCounts(r), before, 'nothing deleted by the drop');
  // r12 F1: no partition is left to hold the records, so they wait on the
  // reserved '~parked' row (never discarded); no artist or org row remains.
  assert.equal(r.prepare("SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition <> '~parked'").get().n, 0);
  assert.ok(JSON.parse(r.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition = '~parked'").get().as_of_json).__parked.length > 0, 'the records are kept');
  assert.deepEqual(keptLocalRows(r, dropped), { comments: 1, creative_post_analyses: 1, journal_notes: 1 }, 'reported as kept');
  // The artist comes back (the same team, or a fresh first apply of it).
  const x = await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T03:00:00.000Z', 3).filePath, CLAIM);
  assert.equal(x.ok, true, `${x.code} ${x.message}`);
  assert.equal(x.localRemap.removed, 0, 'nothing of the reader\'s is deleted');
  assert.deepEqual(rowCounts(r), before, 'every row still there');
  r.close(); w.close();
});

// apply2 (critic L1): with a kept artist and no org row, the records wait on the
// kept artist's row and the rows re-link when their artist comes back.
test('apply2 L1: no org row but a kept artist: the dropped artist\'s rows are parked there and re-link on return', async () => {
  const { wf, w, p } = writerWithMove();
  const rf = freshDb('r-noorg-keep.db');
  const r = open(rf);
  for (const part of [`artist:${A}`, `artist:${B}`]) {
    assert.equal((await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  }
  addReaderRows(r, p);
  const before = readerRows(r);
  assert.deepEqual(dropArtistPartitions(r, { keep: [`artist:${B}`] }), [`artist:${A}`]);
  const kept = JSON.parse(r.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(`artist:${B}`).as_of_json);
  assert.equal(kept.__parked.length, 5, 'four links and the pitch dismissal');
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 1, 'kept');
  w.prepare("UPDATE posts SET caption = 'touch' WHERE id = ?").run(p);
  assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM)).ok, true);
  assert.deepEqual(readerRows(r), before, 'back on the post and the event, byte-identical');
  noParkedLeft(r);
  r.close(); w.close();
});

// apply2 critic c2-M1: a twin is used only for an artist the writer MERGED
// (the org edition's signed merges list, from the writer's merge journal). A
// plain archive or removal folds into nobody, and a merge folds into its own
// target, never into another team artist's copy of a collab post.
function linkState(r) {
  return {
    comment: { ...r.prepare("SELECT account_id, post_id FROM comments WHERE external_comment_id = 'c1'").get() },
    analysis: { ...r.prepare("SELECT account_id, post_id FROM creative_post_analyses WHERE id = 'an1'").get() },
    note: { ...r.prepare("SELECT account_id, scope_type, scope_ref FROM journal_notes WHERE id = 'n1'").get() },
  };
}
const onA = (p) => ({
  comment: { account_id: A, post_id: p },
  analysis: { account_id: A, post_id: p },
  note: { account_id: A, scope_type: 'post', scope_ref: String(p) },
});
async function applyAll(r, list) {
  for (const e of list) {
    const x = await applyEdition(r, e.filePath, CLAIM);
    assert.equal(x.ok, true, `${e.manifest.partition}: ${x.code} ${x.message}`);
  }
}

test('apply2 c2-M1: a plain archive (no merge) never folds onto another artist\'s collab copy; the rows re-link when the artist returns', async () => {
  const wf = freshDb('w-x1.db');
  const w = open(wf);
  artist(w, A); artist(w, C);
  const p = twinPost(w, A, 'mv');
  const q = twinPost(w, C, 'mv');
  const rf = freshDb('r-x1.db');
  const r = open(rf);
  await applyAll(r, ['org', `artist:${A}`, `artist:${C}`].map((part) => edition(wf, part, '2026-09-30T01:00:00.000Z')));
  addReaderRows(r, p);
  w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A); // archived; the writer keeps A's rows
  const org2 = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
  assert.equal(Object.hasOwn(org2.manifest.sidecars, 'merges'), false, 'an archive is not a merge');
  await applyAll(r, [org2]);
  const parked = linkState(r);
  assert.deepEqual(parked, {
    comment: { account_id: A, post_id: null },
    analysis: { account_id: A, post_id: -1 },
    note: { account_id: A, scope_type: 'artist', scope_ref: null },
  }, 'kept, parked, still filed under A');
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(q).n, 0, 'C\'s copy adopts nothing');
  w.prepare('UPDATE accounts SET archived_at = NULL WHERE id = ?').run(A); // A comes back
  await applyAll(r, [edition(wf, 'org', '2026-09-30T03:00:00.000Z', 3), edition(wf, `artist:${A}`, '2026-09-30T03:00:00.000Z', 2)]);
  assert.deepEqual(linkState(r), onA(p), 'back on A\'s own post, under A');
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(p).n, 1);
  noParkedLeft(r);
  r.close(); w.close();
});

for (const order of ['org first', 'B first']) {
  test(`apply2 c2-M1: a merge that MOVES A's post to B, C holding a collab copy (${order}): the rows follow the post to B, never to C`, async () => {
    const wf = freshDb(`w-x2-${order}.db`);
    const w = open(wf);
    artist(w, A); artist(w, B); artist(w, C);
    const p = twinPost(w, A, 'mv');
    twinPost(w, B, 'stay');
    const q = twinPost(w, C, 'mv');
    const rf = freshDb(`r-x2-${order}.db`);
    let r = open(rf);
    await applyAll(r, ['org', `artist:${A}`, `artist:${B}`, `artist:${C}`].map((part) => edition(wf, part, '2026-09-30T01:00:00.000Z')));
    addReaderRows(r, p);
    w.prepare('UPDATE posts SET account_id = ? WHERE id = ?').run(B, p);
    w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A);
    journalMerge(w, A, B);
    const org2 = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
    assert.deepEqual(org2.manifest.sidecars.merges, { [A]: B });
    const b2 = edition(wf, `artist:${B}`, '2026-09-30T02:00:00.000Z', 2);
    for (const e of order === 'org first' ? [org2, b2] : [b2, org2]) {
      await applyAll(r, [e]);
      r.close(); r = open(rf); // a quit between the two applies
    }
    const s = linkState(r);
    assert.equal(s.comment.post_id, p, 'the comment follows the moved post');
    assert.equal(s.analysis.post_id, p);
    assert.deepEqual([s.note.scope_type, s.note.scope_ref], ['post', String(p)]);
    for (const x of [s.comment, s.analysis, s.note]) assert.notEqual(x.account_id, C, 'never filed under C');
    assert.equal(r.prepare('SELECT account_id FROM posts WHERE id = ?').get(p).account_id, B);
    assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(q).n, 0, 'C\'s copy adopts nothing');
    noParkedLeft(r);
    r.close(); w.close();
  });
}

for (const order of ['org first', 'B first']) {
  test(`apply2 c2-M1: a merge that folds onto B's twin while C also holds a copy (${order}): the rows go to B's twin`, async () => {
    const wf = freshDb(`w-x3-${order}.db`);
    const w = open(wf);
    artist(w, A); artist(w, B); artist(w, C);
    const pa = twinPost(w, A, 'mv');
    const pb = twinPost(w, B, 'mv');
    const pc = twinPost(w, C, 'mv');
    const rf = freshDb(`r-x3-${order}.db`);
    const r = open(rf);
    await applyAll(r, ['org', `artist:${A}`, `artist:${B}`, `artist:${C}`].map((part) => edition(wf, part, '2026-09-30T01:00:00.000Z')));
    addReaderRows(r, pa);
    w.prepare('DELETE FROM posts WHERE id = ?').run(pa);
    w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A);
    w.prepare("UPDATE posts SET caption = 'touch' WHERE id = ?").run(pb);
    journalMerge(w, A, B);
    const org2 = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
    const b2 = edition(wf, `artist:${B}`, '2026-09-30T02:00:00.000Z', 2);
    await applyAll(r, order === 'org first' ? [org2, b2] : [b2, org2]);
    assert.deepEqual(linkState(r), {
      comment: { account_id: B, post_id: pb },
      analysis: { account_id: B, post_id: pb },
      note: { account_id: B, scope_type: 'post', scope_ref: String(pb) },
    });
    assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(pc).n, 0, 'C\'s copy adopts nothing');
    noParkedLeft(r);
    r.close(); w.close();
  });
}

test('apply2 c2-M1: an undone merge is no merge: a later archive parks the rows and folds nothing', async () => {
  const wf = freshDb('w-x4.db');
  const w = open(wf);
  artist(w, A); artist(w, B);
  const pa = twinPost(w, A, 'mv');
  const pb = twinPost(w, B, 'mv');
  const rf = freshDb('r-x4.db');
  const r = open(rf);
  await applyAll(r, ['org', `artist:${A}`, `artist:${B}`].map((part) => edition(wf, part, '2026-09-30T01:00:00.000Z')));
  addReaderRows(r, pa);
  journalUndo(w, journalMerge(w, A, B)); // merged, then undone
  w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A); // later only archived
  const org2 = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
  assert.equal(Object.hasOwn(org2.manifest.sidecars, 'merges'), false);
  await applyAll(r, [org2]);
  const s = linkState(r);
  assert.equal(s.comment.post_id, null);
  assert.equal(s.analysis.post_id, -1);
  assert.equal(s.note.scope_type, 'artist');
  for (const x of [s.comment, s.analysis, s.note]) assert.equal(x.account_id, A);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?').get(pb).n, 0);
  r.close(); w.close();
});

test('apply2 c2-M1: the org edition lists only merges off the team into it, follows a chain, and hashes like partitionContentHash', async () => {
  const wf = freshDb('w-x5.db');
  const w = open(wf);
  for (const id of [A, B, C, 'acct-d', 'acct-e']) artist(w, id);
  const none = edition(wf, 'org', '2026-09-30T01:00:00.000Z');
  assert.equal(Object.hasOwn(none.manifest.sidecars, 'merges'), false, 'no merge: the sidecars are as before');
  assert.equal(build.partitionContentHash({ sourceDbPath: wf, partition: 'org', format: 1 }).content_hash, none.manifest.content_hash);
  journalMerge(w, A, B); // A -> B, then B -> C: A ends on C
  journalMerge(w, B, C);
  journalMerge(w, 'acct-d', 'acct-x'); // into an artist not on the team: not listed
  journalMerge(w, 'acct-e', C); // its source is still on the team (not archived): not listed
  for (const id of [A, B, 'acct-d']) w.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, id);
  const org = edition(wf, 'org', '2026-09-30T02:00:00.000Z', 2);
  assert.deepEqual(org.manifest.sidecars.merges, { [A]: C, [B]: C });
  assert.equal(build.partitionContentHash({ sourceDbPath: wf, partition: 'org', format: 1 }).content_hash, org.manifest.content_hash);
  w.close();
});

// apply2 critic c2-L1: rows an artist's own apply parked (A before B), then
// every artist dropped with no row to hold the records (an org switch before any
// org edition), then the post comes back in B's edition: nothing is deleted at
// any step.
test('apply2 c2-L1: parked rows dropped with no row to hold them are kept through the drop and the next apply', async () => {
  const { wf, w, p } = writerWithMove();
  const rf = freshDb('r-noorg-parked.db');
  const r = open(rf);
  for (const part of [`artist:${A}`, `artist:${B}`]) {
    assert.equal((await applyEdition(r, edition(wf, part, '2026-09-30T01:00:00.000Z').filePath, CLAIM)).ok, true);
  }
  addReaderRows(r, p);
  const before = rowCounts(r);
  w.prepare('UPDATE posts SET account_id = ? WHERE id = ?').run(B, p);
  assert.equal((await applyEdition(r, edition(wf, `artist:${A}`, '2026-09-30T02:00:00.000Z', 2).filePath, CLAIM)).ok, true);
  assert.equal(linkState(r).comment.post_id, null, 'parked by A\'s apply');
  assert.deepEqual(dropArtistPartitions(r, { setTeam: null }).sort(), [`artist:${A}`, `artist:${B}`]);
  assert.deepEqual(rowCounts(r), before, 'nothing deleted by the drop');
  const x = await applyEdition(r, edition(wf, `artist:${B}`, '2026-09-30T03:00:00.000Z', 3).filePath, CLAIM);
  assert.equal(x.ok, true, `${x.code} ${x.message}`);
  assert.equal(x.localRemap.removed, 0, 'nothing of the reader\'s is deleted');
  assert.deepEqual(rowCounts(r), before, 'every row still there');
  r.close(); w.close();
});
