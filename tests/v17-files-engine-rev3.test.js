'use strict';

// 1.7 Files engine, part 5: the critic's round-3 repros kept as regression
// tests (H1 cover art for a release called "The Contract", H2 resumed rows
// show what Add will restore, H3 only link errors are bad-link, H4 a restore
// by hand mid-copy, H5 a second drop on another page, H6 leftovers), plus the
// Apple-made encrypted PDFs (tests/fixtures/files/pdf/apple-*.pdf, from
// CoreGraphics and PDFKit) and a FIFO. Synthetic DB from the real migration
// runner; generated files in a temp folder. No Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-rev3-'));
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
const { createIntake, blobRel, isContract } = require('../electron/files/intake');
const G = require('../electron/files/guess');
const S = require('../electron/files/sniff');
const B = require('./fixtures/files/builders');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* gone */ }
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const DAY = 86400e3;
let clock = Date.parse('2026-10-01T12:00:00.000Z');
const now = () => new Date(clock).toISOString();
for (const [id, name] of [['acc-mel', 'Elias Fry'], ['acc-kit', 'Delia Stone'], ['acc-zoe', 'Zoe Lane']]) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, now(), now());
}
db.prepare("INSERT INTO releases (id, title, account_id, canonical_key, created_at, updated_at) VALUES ('rel-1', 'Blue Fields', 'acc-kit', 'blue-skies', ?, ?)").run(now(), now());
db.prepare("INSERT INTO releases (id, title, account_id, canonical_key, created_at, updated_at) VALUES ('rel-c', 'The Contract', 'acc-mel', 'the-contract', ?, ?)").run(now(), now());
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

const live = () => db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE deleted_at IS NULL AND version_of IS NULL').get().n;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- H1: the contract policy and release titles -------------------------------
test('H1: cover art for a release called "The Contract" is allowed; "Elias Fry contract.pdf" is still refused (repro C, C2)', async () => {
  const { e } = engine();
  await e.start();
  const cover = await e.stage(src('The Contract cover.png', B.png(1400, 1400)));
  assert.equal(cover.ok, true, cover.reason);
  assert.equal(cover.guess.release.value, 'rel-c');
  // No release called "Agreement": an image is never refused by its name alone.
  const art = await e.stage(src('Elias Fry - Agreement single art.png', B.png(1000, 1000)));
  assert.equal(art.ok, true, art.reason);
  // A document named after the release is folded the same way.
  const sheet = await e.stage(src('The Contract one sheet.pdf'));
  assert.equal(sheet.ok, true, sheet.reason);
  const real = await e.stage(src('Elias Fry contract.pdf'));
  assert.deepEqual([real.ok, real.code, real.by], [false, 'contract-suspected', 'name']);
  const nda = await e.stage(src('The Contract NDA.pdf'));
  assert.deepEqual([nda.ok, nda.code], [false, 'contract-suspected']);
});

test('H1: isContract folds entity names, and an image needs text evidence', () => {
  const ents = G.candidates(db);
  const names = [...ents.accounts, ...ents.releases, ...ents.events].map((x) => x.n);
  assert.equal(isContract({ name: 'The Contract cover.png', family: 'image', entities: names }).contract, false);
  assert.equal(isContract({ name: 'The Contract press.pdf', family: 'document', entities: names }).contract, false);
  assert.equal(isContract({ name: 'The Contract press.pdf', family: 'document' }).contract, true); // no fold without names
  assert.equal(isContract({ name: 'contract.jpg', family: 'image' }).contract, false);
  assert.equal(isContract({ name: 'scan.jpg', family: 'image', text: 'IN WITNESS WHEREOF, hereinafter the Artist' }).contract, true);
});

test('H1: the default policy ("ask") stages a contract as contract-suspected, and contractOk adds it anyway', async () => {
  const { e } = engine();
  await e.start();
  const p = src('Elias Fry booking agreement.pdf');
  const r = await e.stage(p);
  assert.deepEqual([r.ok, r.code, r.by], [false, 'contract-suspected', 'name']);
  assert.match(r.reason, /add it anyway/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intake_queue').get().n, 0, 'a suspected contract is not queued');
  const ok = await e.stage(p, { contractOk: true });
  assert.equal(ok.ok, true, ok.reason);
  // Add anyway really adds it (critic F4).
  const added = await e.add(ok.queueId, {});
  assert.equal(added.ok, true, added.reason);
  assert.equal(item(added.itemId).display_name.length > 0, true);
  assert.equal(item(added.itemId).deleted_at, null);
  // A text hit (legal phrasing, plain name) asks the same way and adds the same way.
  const t = src('scan 0412.pdf', B.pdf('IN WITNESS WHEREOF the parties hereto, hereinafter the Artist, agree'));
  const tr = await e.stage(t);
  assert.deepEqual([tr.ok, tr.code, tr.by], [false, 'contract-suspected', 'text']);
  const tok = await e.stage(t, { contractOk: true });
  assert.equal(tok.ok, true, tok.reason);
  const tadd = await e.add(tok.queueId, {});
  assert.equal(tadd.ok, true, tadd.reason);
  assert.ok(db.prepare('SELECT 1 FROM file_items WHERE id = ?').get(tadd.itemId));
  // An explicit 'ask' behaves the same.
  const { e: e3 } = engine({ policy: { contracts: 'ask' } });
  await e3.start();
  assert.equal((await e3.stage(p)).code, 'contract-suspected');
  // 'refuse' is a hard refusal: contractOk changes nothing.
  const { e: e2 } = engine({ policy: { contracts: 'refuse' } });
  await e2.start();
  const hard = await e2.stage(p, { contractOk: true });
  assert.deepEqual([hard.ok, hard.code], [false, 'contract']);
});

// ---- H2: resumed rows show what Add will restore -------------------------------
test('H2: after a restart, waiting() and preview() carry the same willRestore that add() then does', async () => {
  const { userData, e } = engine();
  await e.start();
  const bytes = B.pdf('resume restore');
  const a = await e.importFile(src('first.pdf', bytes), { accountId: 'acc-mel', eventId: 'ev-mel' });
  W.softDelete({ ids: [a.itemId] }, { db, now: now() });
  const s = await e.stage(src('again.pdf', bytes), { dropTarget: { kind: 'release', id: 'rel-1' } });
  assert.ok(s.willRestore);

  const e2 = createIntake({ userData, db, now, freeBytes: async () => Infinity });
  const st = await e2.start();
  assert.equal(st.waiting.length, 1);
  assert.deepEqual(st.waiting[0].willRestore, s.willRestore);
  const pv = e2.preview(s.queueId);
  assert.equal(pv.ok, true);
  assert.deepEqual(pv.willRestore, s.willRestore);
  const r = await e2.add(s.queueId, {});
  assert.deepEqual([r.restored, r.itemId, r.changed], [true, s.willRestore.itemId, s.willRestore.changed]);
  assert.deepEqual([item(r.itemId).account_id, item(r.itemId).release_id, item(r.itemId).event_id],
    [s.willRestore.accountId, s.willRestore.releaseId, s.willRestore.eventId]);
  assert.equal(e2.preview(s.queueId).code, 'gone');
});

test('H2: preview() follows the library: a restore by hand since stage time clears willRestore', async () => {
  const { e } = engine();
  await e.start();
  const bytes = B.pdf('follow me');
  const a = await e.importFile(src('f1.pdf', bytes));
  W.softDelete({ ids: [a.itemId] }, { db, now: now() });
  const s = await e.stage(src('f2.pdf', bytes));
  assert.equal(e.preview(s.queueId).willRestore.itemId, a.itemId);
  W.restore({ ids: [a.itemId] }, { db, now: now() });
  assert.equal(e.preview(s.queueId).willRestore, null);
  assert.equal(e.waiting()[0].willRestore, null);
});

// ---- H3: only link errors are bad-link -----------------------------------------
test('H3: a name the write model refuses is code invalid, not bad-link (repro F); an unknown artist is still bad-link', async () => {
  const { userData, e } = engine();
  await e.start();
  const s = await e.stage(src('long.pdf'));
  const r = await e.add(s.queueId, { displayName: 'x'.repeat(400) });
  assert.deepEqual([r.ok, r.code], [false, 'invalid']);
  assert.match(r.reason, /too long/i);
  const r2 = await e.add(s.queueId, { accountId: 'acc-nobody' });
  assert.deepEqual([r2.ok, r2.code, r2.reason], [false, 'bad-link', 'Unknown artist.']);
  const r3 = await e.add(s.queueId, { accountId: 'acc-mel', releaseId: 'rel-1' });
  assert.deepEqual([r3.ok, r3.code], [false, 'bad-link']);
  assert.deepEqual(walk(path.join(userData, 'files')), []); // refused before any copy
  assert.equal(e.waiting().length, 1);
});

// ---- H4: a restore by hand during the copy -------------------------------------
test('H4: a deleted item restored by hand while add() copies ends as already-in-library, not a duplicate (repro E)', async () => {
  let fire = null;
  const { e } = engine({ hooks: { beforeRow: () => fire && fire() } });
  await e.start();
  const bytes = B.pdf('race me');
  const a = await e.importFile(src('race.pdf', bytes), { accountId: 'acc-mel' });
  W.softDelete({ ids: [a.itemId] }, { db, now: now() });
  const s = await e.stage(src('race2.pdf', bytes));
  assert.equal(s.willRestore.itemId, a.itemId);
  fire = () => { W.restore({ ids: [a.itemId] }, { db, now: now() }); fire = null; };
  const r = await e.add(s.queueId, {});
  assert.deepEqual([r.ok, r.code, r.existing.map((x) => x.id)], [false, 'already-in-library', [a.itemId]]);
  assert.equal(live(), 1);
  assert.equal(e.waiting().length, 1); // still waiting: the person can discard it or add another
  assert.equal((await e.diskIntegrity()).ok, true);
});

test('H4: when the library changes mid-copy the result says branchChanged (dry run add, real write restore)', async () => {
  let fire = null;
  const { e } = engine({ hooks: { beforeRow: () => fire && fire() } });
  await e.start();
  const bytes = B.pdf('branch change');
  const s = await e.stage(src('b.pdf', bytes));
  assert.equal(s.willRestore, null);
  let other = null;
  fire = () => {
    fire = null;
    other = W.addItem({ sha256: sha(bytes), sizeBytes: bytes.length, mime: 'application/pdf', originalName: 'elsewhere.pdf',
      storedPath: blobRel(sha(bytes)), displayName: 'elsewhere.pdf' }, { db, now: now() }).itemId;
    W.softDelete({ ids: [other] }, { db, now: now() });
  };
  const r = await e.add(s.queueId, {});
  assert.deepEqual([r.ok, r.kind, r.restored, r.itemId, r.branchChanged], [true, 'restore', true, other, true]);
  assert.equal(live(), 1);
  // Without a change there is no flag.
  const s2 = await e.stage(src('plain.pdf'));
  const r2 = await e.add(s2.queueId, {});
  assert.deepEqual([r2.kind, Object.hasOwn(r2, 'branchChanged')], ['add', false]);
});

// ---- H5: a second drop on another target -------------------------------------
test('H5: the same waiting bytes dropped again on a release adopt that release (repro I); a plain drop keeps it', async () => {
  const { e } = engine();
  await e.start();
  const bytes = B.pdf('dup target');
  const s1 = await e.stage(src('d1.pdf', bytes));
  assert.equal(s1.guess.release.value, null);
  const s2 = await e.stage(src('d2.pdf', bytes), { dropTarget: { kind: 'release', id: 'rel-1' } });
  assert.deepEqual([s2.duplicateOf, s2.retargeted, s2.guess.release.value, s2.guess.account.value], [s1.queueId, true, 'rel-1', 'acc-kit']);
  const w = e.waiting();
  assert.deepEqual([w.length, w[0].guessedReleaseId, w[0].guessedAccountId], [1, 'rel-1', 'acc-kit']);
  const listed = RM.listIntake({}, { db, now: now() }).rows[0];
  assert.deepEqual([listed.dropTarget, listed.guessSources.release], [{ kind: 'release', id: 'rel-1' }, 'drop']);
  // A third drop with no page target leaves the release in place.
  const s3 = await e.stage(src('d3.pdf', bytes));
  assert.deepEqual([s3.retargeted, s3.guess.release.value], [false, 'rel-1']);
  const r = await e.add(s1.queueId, {});
  assert.deepEqual([item(r.itemId).release_id, item(r.itemId).account_id], ['rel-1', 'acc-kit']);
});

// ---- H6: leftovers ------------------------------------------------------------
test('H6: the whole-file PDF scanner is gone, and the purge takes items deleted MORE than 30 days ago (F9 open) (repro K)', async () => {
  assert.equal(S.createPdfEncryptScanner, undefined);
  const { e } = engine();
  await e.start();
  const a = await e.importFile(src('b30.pdf'));
  const start = clock;
  try {
    W.softDelete({ ids: [a.itemId] }, { db, now: now() });
    clock += 30 * DAY;
    assert.equal((await e.purgeAtIdle({ idle: true })).purgedItems, 0);
    clock += 1000;
    assert.equal((await e.purgeAtIdle({ idle: true })).purgedItems, 1);
  } finally { clock = start; }
});

// ---- excellence: Apple-made encrypted PDFs; a FIFO -----------------------------
test('Apple-made encrypted PDFs (CoreGraphics R4 AESV2 / RC4, PDFKit R3 RC4): owner-only allowed, user password refused', async () => {
  // Made by the critic's mk.swift (CGPDFContext and PDFDocument.write, owner 'owner', user 'user').
  const want = {
    'apple-cg-owner.pdf': [true, true, false], 'apple-cg-owner128.pdf': [true, true, false], 'apple-pk-owner.pdf': [true, true, false],
    'apple-cg-user.pdf': [false, false, 'password'], 'apple-pk-user.pdf': [false, false, 'password'],
  };
  for (const [f, [allowed, restricted, lock]] of Object.entries(want)) {
    const r = await S.sniffFile(path.join(FIX, f), { name: f });
    assert.deepEqual([r.kind, r.allowed, !!r.restricted, r.lock || false], ['pdf', allowed, restricted, lock], f);
  }
  const { e } = engine();
  await e.start();
  assert.equal((await e.stage(src('pk.pdf', fs.readFileSync(path.join(FIX, 'apple-pk-user.pdf'))))).code, 'password');
  assert.equal((await e.stage(src('cg.pdf', fs.readFileSync(path.join(FIX, 'apple-cg-owner.pdf'))))).ok, true);
});

test('a FIFO is refused at once, never a hang', { skip: process.platform === 'win32' }, async () => {
  const { e } = engine();
  await e.start();
  const f = path.join(SRC, 'pipe');
  require('child_process').execFileSync('mkfifo', [f]);
  const r = await Promise.race([e.stage(f), new Promise((res) => setTimeout(() => res('HANG'), 3000))]);
  assert.notEqual(r, 'HANG');
  assert.deepEqual([r.ok, r.code], [false, 'unsupported']);
});
