'use strict';

// 1.7 Files engine, part 4: the critic's round-2 repros kept as regression
// tests (G1 restore keeps what the drop said, G2 owner-password PDFs open
// freely, G3 accented text before %PDF-, G4 a bad link refused before any
// copy, G5 confirmations in guess_corrections) and the hardening that came
// with them (stage-time signature, disputed confidence cap, one queue job per
// file with a space reservation, the dataless flag, stray folders, symlinked
// blobs). Real encrypted PDFs in tests/fixtures/files/pdf/ were made with
// pypdf 6.12.2 (owner password 'ownerpw'; user-*.pdf also have the user
// password 'secret'), one per revision R2-R6. Synthetic DB from the real
// migration runner; generated files in a temp folder. No Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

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
const W = require('../electron/v2/write-models/files');
const RM = require('../electron/v2/read-models/files-read-model');
const { createIntake, blobRel, isDataless } = require('../electron/files/intake');
const S = require('../electron/files/sniff');
const B = require('./fixtures/files/builders');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* gone */ }
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const DAY = 86400e3;
const MARGIN = 100 * 1024 * 1024;
const clock = Date.parse('2026-10-01T12:00:00.000Z');
const now = () => new Date(clock).toISOString();
for (const [id, name] of [['acc-mel', 'Elias Fry'], ['acc-kit', 'Delia Stone'], ['acc-zoe', 'Zoe Lane']]) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, now(), now());
}
db.prepare("INSERT INTO releases (id, title, account_id, canonical_key, created_at, updated_at) VALUES ('rel-1', 'Blue Fields', 'acc-kit', 'blue-skies', ?, ?)").run(now(), now());
db.prepare(`INSERT INTO events (id, account_id, type, title, starts_at, start_day, central_day, created_at, updated_at)
            VALUES ('ev-mel', 'acc-mel', 'show', 'Roxy night', '2026-09-01T20:00:00Z', '2026-09-01', '2026-09-01', ?, ?)`).run(now(), now());

const SRC = path.join(TEST_BASE, 'desktop');
fs.mkdirSync(SRC, { recursive: true });
function src(name, bytes) {
  const p = path.join(SRC, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, bytes || B.pdf(`n ${crypto.randomUUID()}`));
  return p;
}
const FIX = path.join(__dirname, 'fixtures', 'files', 'pdf');
let lib = 0;
function engine(extra = {}) {
  lib += 1;
  db.exec('DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue; DELETE FROM guess_corrections;');
  const userData = path.join(TEST_BASE, `lib-${lib}`);
  return { userData, e: createIntake({ userData, db, now, freeBytes: async () => Infinity, ...extra }) };
}
const walk = (d) => {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(d); } catch (_) { return out; }
  for (const f of names) {
    const p = path.join(d, f);
    if (fs.lstatSync(p).isDirectory()) out.push(...walk(p)); else out.push(path.relative(d, p));
  }
  return out;
};
const item = (id) => ({ ...db.prepare('SELECT account_id, release_id, event_id, type, display_name, deleted_at FROM file_items WHERE id = ?').get(id) });

// ---- G1: restore keeps what the drop said ----------------------------------------
test('G1: re-adding deleted bytes dropped on another artist’s release restores onto that release (repro P5)', async () => {
  const { e } = engine();
  await e.start();
  const bytes = B.pdf('restore me');
  const a = await e.importFile(src('one.pdf', bytes), { accountId: 'acc-mel', eventId: 'ev-mel' });
  assert.deepEqual([item(a.itemId).account_id, item(a.itemId).event_id], ['acc-mel', 'ev-mel']);
  W.softDelete({ ids: [a.itemId] }, { db, now: now() });

  const s = await e.stage(src('two.pdf', bytes), { dropTarget: { kind: 'release', id: 'rel-1' } });
  assert.deepEqual([s.guess.release.value, s.guess.account.value, s.guess.account.source], ['rel-1', 'acc-kit', 'drop']);
  // The sheet is told what Add will do: the old item comes back, on Delia's release, Elias's show cleared.
  assert.deepEqual(s.willRestore, {
    itemId: a.itemId, displayName: 'one.pdf', type: item(a.itemId).type, accountId: 'acc-kit', releaseId: 'rel-1', eventId: null,
    changed: ['accountId', 'releaseId', 'eventId'],
  });
  const r = await e.addAll(); // Add all sends no choices
  assert.equal(r.ok, true);
  const out = r.added[0];
  assert.deepEqual([out.itemId, out.restored, out.changed], [a.itemId, true, ['accountId', 'releaseId', 'eventId']]);
  assert.deepEqual(item(a.itemId), { ...item(a.itemId), account_id: 'acc-kit', release_id: 'rel-1', event_id: null, deleted_at: null, display_name: 'one.pdf' });
});

test('G1: a restore without a drop keeps the item’s own artist over a name guess; an explicit choice still wins', async () => {
  const { e } = engine();
  await e.start();
  const bytes = B.pdf('keep my artist');
  const a = await e.importFile(src('first.pdf', bytes), { accountId: 'acc-mel' });
  W.softDelete({ ids: [a.itemId] }, { db, now: now() });
  const s = await e.stage(src('Zoe Lane promo.pdf', bytes));
  assert.deepEqual([s.guess.account.value, s.guess.account.source], ['acc-zoe', 'name']);
  assert.deepEqual([s.willRestore.accountId, s.willRestore.changed], ['acc-mel', []]);
  const r = await e.add(s.queueId, {});
  assert.deepEqual([r.restored, r.changed, item(a.itemId).account_id], [true, [], 'acc-mel']);

  W.softDelete({ ids: [a.itemId] }, { db, now: now() });
  const s2 = await e.stage(src('again.pdf', bytes));
  const r2 = await e.add(s2.queueId, { accountId: 'acc-zoe', displayName: 'Zoe promo' });
  assert.deepEqual([r2.restored, r2.changed, item(a.itemId).account_id, item(a.itemId).display_name],
    [true, ['accountId', 'displayName'], 'acc-zoe', 'Zoe promo']);
});

test('G1: live bytes never take the restore path (willRestore is null)', async () => {
  const { e } = engine();
  await e.start();
  const bytes = B.pdf('live');
  await e.importFile(src('live.pdf', bytes));
  const s = await e.stage(src('live again.pdf', bytes), { dropTarget: { kind: 'artist', id: 'acc-zoe' } });
  assert.equal(s.willRestore, null);
  assert.equal((await e.add(s.queueId, {})).code, 'already-in-library');
});

// ---- G2: PDF encryption ------------------------------------------------------------
test('G2: owner-password-only PDFs (R2-R6) are added; user-password PDFs are refused as password (real pypdf files)', async () => {
  const { e } = engine();
  await e.start();
  for (const r of ['r2', 'r3', 'r4', 'r5', 'r6']) {
    const owner = fs.readFileSync(path.join(FIX, `owner-${r}.pdf`));
    const sn = await S.sniffBuffer(owner);
    assert.deepEqual([sn.kind, sn.allowed, !!sn.encrypted, sn.restricted], ['pdf', true, false, true], `owner ${r}`);
    const st = await e.stage(src(`owner-${r}.pdf`, owner));
    assert.equal(st.ok, true, `owner ${r} staged`);
    const user = await e.stage(src(`user-${r}.pdf`, fs.readFileSync(path.join(FIX, `user-${r}.pdf`))));
    assert.deepEqual([user.ok, user.code], [false, 'password'], `user ${r}`);
    assert.match(user.reason, /password-protected/);
  }
});

test('G2: page text that mentions /Encrypt is not encryption (repro P3); an unusable dictionary gets a true reason', async () => {
  const { e } = engine();
  await e.start();
  const mention = await e.stage(src('pdf security notes.pdf', B.pdf('Set /Encrypt 5 0 R in the trailer', { flate: false })));
  assert.equal(mention.ok, true);
  const unknown = await e.stage(src('odd.pdf', B.pdf('x', { encrypt: 'unknown' })));
  assert.deepEqual([unknown.ok, unknown.code], [false, 'encrypted']);
  assert.doesNotMatch(unknown.reason, /password/);
});

test('G2: /Encrypt counts in a cross-reference stream dictionary, not in an ordinary object', async () => {
  const base = B.pdf('x', { encrypt: true });
  const cut = base.indexOf('trailer');
  const encObj = base.subarray(base.indexOf('5 0 obj'), cut);
  const body = base.subarray(0, base.indexOf('5 0 obj'));
  const xref = Buffer.from(`6 0 obj << /Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Encrypt 5 0 R /ID [<${'33'.repeat(16)}> <${'33'.repeat(16)}>] /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n0\n%%EOF\n`);
  const viaXref = await S.sniffBuffer(Buffer.concat([body, encObj, xref]));
  assert.deepEqual([viaXref.encrypted, viaXref.lock], [true, 'password']);
  const ordinary = Buffer.from(`7 0 obj << /Type /Annot /Encrypt 5 0 R >> endobj\ntrailer << /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`);
  const plain = await S.sniffBuffer(Buffer.concat([body, encObj, ordinary]));
  assert.deepEqual([!!plain.encrypted, plain.allowed], [false, true]);
});

// ---- G3 ------------------------------------------------------------------------------
test('G3: accented UTF-8 prose before %PDF- is text, not a damaged PDF (repro P1)', async () => {
  const r = await S.sniffBuffer(Buffer.from('# Café notes\nThe header must be %PDF-1.7 at the top — “really”.\n', 'utf8'), { name: 'notes.md' });
  assert.deepEqual([r.kind, !!r.damaged, r.allowed], ['md', false, true]);
  // Windows-1252 bytes (é = 0xE9, en dash = 0x96): not UTF-8, still prose.
  const l1 = await S.sniffBuffer(Buffer.from('R\xe9sum\xe9 \x96 see %PDF-1.4 spec\n', 'latin1'), { name: 'n.txt' });
  assert.deepEqual([l1.kind, l1.allowed], ['txt', true]);
  // A real PDF with binary junk before the header is still a PDF.
  const junk = await S.sniffBuffer(Buffer.concat([Buffer.from([0x00, 0xff, 0xfe, 0x01]), B.pdf('x')]));
  assert.equal(junk.kind, 'pdf');
});

// ---- G4 ------------------------------------------------------------------------------
test('G4: add() with an unknown artist or a crossing link is refused before any bytes are copied (repro P13)', async () => {
  const { userData, e } = engine();
  await e.start();
  const s = await e.stage(src('bad.pdf'));
  const bad = await e.add(s.queueId, { accountId: 'nope' });
  assert.deepEqual([bad.ok, bad.code, bad.reason], [false, 'bad-link', 'Unknown artist.']);
  const crossing = await e.add(s.queueId, { accountId: 'acc-mel', releaseId: 'rel-1' });
  assert.deepEqual([crossing.ok, crossing.code], [false, 'bad-link']);
  assert.match(crossing.reason, /another artist/);
  assert.deepEqual(walk(path.join(userData, 'files')), []);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM files').get().n, 0);
  assert.equal(e.waiting().length, 1, 'the row still waits');
  const ok = await e.add(s.queueId, { accountId: 'acc-kit', releaseId: 'rel-1' });
  assert.equal(ok.ok, true);
  assert.equal(walk(path.join(userData, 'files')).length, 1);
});

// ---- G5 + stage-time signature ---------------------------------------------------------
test('G5: a kept value with history is stored as a confirming vote (guessed = corrected)', async () => {
  const { e } = engine();
  await e.start();
  const s1 = await e.stage(src('IMG_1.pdf'));
  await e.add(s1.queueId, { accountId: 'acc-kit' });
  const s2 = await e.stage(src('IMG_2.pdf', B.pdf('Elias Fry live at the Roxy')));
  assert.deepEqual([s2.guess.account.value, s2.guess.account.source], ['acc-mel', 'text']);
  await e.add(s2.queueId, { accountId: s2.guess.account.value });
  assert.deepEqual(db.prepare("SELECT guessed_value g, corrected_value c FROM guess_corrections WHERE field = 'account' ORDER BY id").all().map((r) => ({ ...r })),
    [{ g: null, c: 'acc-kit' }, { g: 'acc-mel', c: 'acc-mel' }]);
});

test('excellence: add() learns under the stage-time signature even when a release is created in between', async () => {
  const { e } = engine();
  await e.start();
  const s = await e.stage(src('Night Owl promo.pdf'));
  db.prepare("INSERT INTO releases (id, title, account_id, canonical_key, created_at, updated_at) VALUES ('rel-owl', 'Night Owl', 'acc-zoe', 'night-owl', ?, ?)").run(now(), now());
  try {
    const intake = RM.listIntake({}, { db, now: now() }).rows[0];
    assert.equal(intake.dropTarget.__guess, undefined, 'the read model hides the stored guess');
    assert.deepEqual(intake.guessSources, { type: s.guess.type.source, account: 'none', release: 'none', event: 'none' });
    await e.add(s.queueId, { accountId: 'acc-zoe' });
    const sig = db.prepare('SELECT signature FROM guess_corrections').get().signature;
    assert.equal(sig, s.guess.signature);
    assert.match(sig, /night owl promo/);
  } finally {
    db.prepare("DELETE FROM file_items WHERE release_id = 'rel-owl'").run();
    db.prepare("DELETE FROM releases WHERE id = 'rel-owl'").run();
  }
});

test('excellence: a disputed field or an artist choice keeps the overall confidence under LOW_CONFIDENCE', async () => {
  const { e } = engine();
  await e.start();
  for (const [i, acc] of [[0, 'acc-zoe'], [1, 'acc-zoe'], [2, 'acc-kit']]) {
    const s = await e.stage(src(`scan_${i}.pdf`));
    await e.add(s.queueId, { accountId: acc });
  }
  const s = await e.stage(src('scan_3.pdf'));
  assert.ok(s.guess.disputed.includes('account'));
  assert.ok(s.guess.confidence < W.LOW_CONFIDENCE, String(s.guess.confidence));
  const both = await e.stage(src('Elias Fry and Zoe Lane.pdf'));
  assert.ok(both.guess.ambiguous);
  assert.ok(both.guess.confidence < W.LOW_CONFIDENCE);
  // Added as guessed, the item is flagged low-confidence.
  const r = await e.add(both.queueId, {});
  assert.ok(db.prepare('SELECT guess_confidence c FROM file_items WHERE id = ?').get(r.itemId).c < W.LOW_CONFIDENCE);
});

// ---- per-file jobs + reservation ------------------------------------------------------
test('excellence: stageAll runs one job per file, so a pause lands between files', async () => {
  const { e } = engine();
  await e.start();
  const paths = [src('a1.pdf'), src('a2.pdf'), src('a3.pdf')];
  const seen = [];
  let pausedAt = null;
  // Event-driven (no sleep): wait for the pause the first file's onEach makes.
  let pauseMade;
  const pauseReady = new Promise((r) => { pauseMade = r; });
  const all = e.stageAll(paths, {
    onEach: (r, i, total) => {
      seen.push([i, total, r.ok]);
      if (i === 0) pauseMade(e.pause().then(() => { pausedAt = seen.length; }));
    },
  });
  await (await pauseReady);
  assert.equal(pausedAt, 1, 'the pause drained after one file, not the whole drop');
  assert.equal(e.waiting().length, 1);
  e.resume();
  const out = await all;
  assert.deepEqual(seen, [[0, 3, true], [1, 3, true], [2, 3, true]]);
  assert.equal(out.staged.length, 3);
  await e.idle();
});

test('excellence: a running batch reserves its bytes, so another drop can’t take the space it needs', async () => {
  const f1 = B.pdf('one');
  const f2 = B.pdf('two', { pad: 4000 });
  const f3 = B.pdf('three', { pad: f1.length + 1000 });
  const free = MARGIN + f1.length + f2.length + 10;
  const { e } = engine({ freeBytes: async () => free });
  await e.start();
  let single = null;
  const out = await e.stageAll([src('b1.pdf', f1), src('b2.pdf', f2)], {
    onEach: (r, i) => { if (i === 0) single = e.stage(src('b3.pdf', f3)); },
  });
  assert.deepEqual(out.staged.map((s) => s.ok), [true, true]);
  assert.equal((await single).code, 'no-space');
  // With the batch done, the same file fits.
  assert.equal((await e.stage(src('b3.pdf', f3))).ok, true);
  // A batch that doesn't fit is refused whole, before any copy.
  const big = await e.stageAll([src('c1.pdf', f2), src('c2.pdf', f3)]);
  assert.deepEqual([big.ok, big.code], [false, 'no-space']);
});

// ---- dataless flag, stray folders, symlinked blobs -------------------------------------
test('excellence: the dataless flag decides an iCloud placeholder; the size heuristic is only the fallback', async () => {
  assert.equal(isDataless({ blocks: 0, size: 100 }, 0x40000000), true);
  assert.equal(isDataless({ blocks: 0, size: 100 }, 0), false);
  assert.equal(isDataless({ blocks: 0, size: 100 }, null), false);
  assert.equal(isDataless({ blocks: 0, size: 10000 }, null), true);
  assert.equal(isDataless({ blocks: 8, size: 10000 }, 0x40000000), false);
  const sparse = (name, size) => {
    const p = path.join(SRC, name);
    const fd = fs.openSync(p, 'w');
    fs.ftruncateSync(fd, size);
    fs.closeSync(fd);
    return p;
  };
  const p = sparse('cloud.pdf', 8192);
  if (fs.lstatSync(p).blocks !== 0) return; // not a sparse-capable volume: the pure checks above stand
  const flagged = engine({ statFlags: async () => 0x40000000 });
  await flagged.e.start();
  assert.equal((await flagged.e.stage(p)).code, 'not-downloaded');
  assert.equal((await flagged.e.stage(sparse('tiny.pdf', 100))).code, 'not-downloaded');
  if (process.platform !== 'darwin') return; // the real flag read below is macOS's stat; elsewhere the size fallback applies
  const real = engine(); // the real /usr/bin/stat flags: a sparse local file is not a placeholder
  await real.e.start();
  assert.notEqual((await real.e.stage(p)).code, 'not-downloaded');
});

test('excellence: start() counts only staged files it removed; diskIntegrity reports a symlinked blob as unknown and missing', async () => {
  const { userData, e } = engine();
  await e.start();
  fs.mkdirSync(path.join(userData, 'files-intake', 'staged', 'stray-folder'));
  fs.writeFileSync(path.join(userData, 'files-intake', 'staged', 'left-behind'), 'x');
  const st = await e.start();
  assert.equal(st.removedStaged, 1);
  assert.ok(fs.existsSync(path.join(userData, 'files-intake', 'staged', 'stray-folder')));

  const a = await e.importFile(src('real.pdf'));
  const abs = path.join(userData, 'files', a.storedPath);
  const elsewhere = path.join(TEST_BASE, 'elsewhere.pdf');
  fs.renameSync(abs, elsewhere);
  fs.symlinkSync(elsewhere, abs);
  const sha = path.basename(a.storedPath);
  const di = await e.diskIntegrity();
  assert.deepEqual(di.unknown, [blobRel(sha)]);
  assert.deepEqual(di.missing.map((m) => m.sha256), [sha]);
  assert.equal(di.ok, false);
  const sw = await e.sweepOrphans({ olderThanMs: 0 });
  assert.deepEqual(sw.unknown, [blobRel(sha)]);
  assert.ok(fs.lstatSync(abs).isSymbolicLink(), 'never touched');
  void DAY;
});
