'use strict';

// 1.7 Files engine, part 3: the critic's round-1 repros kept as regression
// tests (learning across artists, honest learned confidence, nested pause,
// expiry without a restart, bounded OLE reads, %PDF- in text, unknown ftyp
// brands, expandDrop reporting, the 50 MB boundary, purge vs import) and the
// hardening that came with them (one space check per batch, symlinked
// folders, legacy Office passwords, the duplicate's own guess). Synthetic DB
// from the real migration runner; generated files in a temp folder. No Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-files-rev1-'));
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
const { createIntake, blobRel } = require('../electron/files/intake');
const S = require('../electron/files/sniff');
const B = require('./fixtures/files/builders');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const DAY = 86400e3;
let clock = Date.parse('2026-10-01T12:00:00.000Z');
const now = () => new Date(clock).toISOString();
for (const [id, name] of [['acc-mel', 'Elias Fry'], ['acc-kit', 'Delia Stone'], ['acc-zoe', 'Zoe Lane']]) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, now(), now());
}

const SRC = path.join(TEST_BASE, 'desktop');
fs.mkdirSync(SRC, { recursive: true });
function src(name, bytes) {
  const p = path.join(SRC, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, bytes || B.pdf(`n ${crypto.randomUUID()}`));
  return p;
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let lib = 0;
function engine(extra = {}) {
  lib += 1;
  db.exec('DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue; DELETE FROM guess_corrections;');
  const userData = path.join(TEST_BASE, `lib-${lib}`);
  return { userData, e: createIntake({ userData, db, now, freeBytes: async () => Infinity, ...extra }) };
}
const ls = (dir) => { try { return fs.readdirSync(dir); } catch (_) { return []; } };
const acct = (s) => [s.guess.account.value, s.guess.account.source];

// ---- F1 / F2: learning -------------------------------------------------------------
test('F1: a correction on one artist’s file never overrides another artist named in the file name', async () => {
  const { e } = engine();
  await e.start();
  const s1 = await e.stage(src('Elias Fry press shot.pdf'));
  assert.deepEqual(acct(s1), ['acc-mel', 'name']);
  await e.add(s1.queueId, { accountId: 'acc-kit' });
  const s2 = await e.stage(src('Zoe Lane press shot.pdf'));
  assert.equal(s2.guess.signature, s1.guess.signature, 'same pattern');
  assert.deepEqual(acct(s2), ['acc-zoe', 'name'], 'the name hit stands');
  // Even the same artist’s next file keeps the direct name hit (learning only fills gaps).
  assert.deepEqual(acct(await e.stage(src('Elias Fry press shot 2.pdf'))), ['acc-mel', 'name']);
});

test('F2: learned confidence is earned by agreement; disagreeing corrections teach nothing', async () => {
  const { e } = engine();
  await e.start();
  const s1 = await e.stage(src('IMG_1001.pdf'));
  assert.equal(s1.guess.account.value, null);
  await e.add(s1.queueId, { accountId: 'acc-mel' });
  const s2 = await e.stage(src('IMG_2002.pdf'));
  assert.deepEqual([...acct(s2), s2.guess.account.confidence], ['acc-mel', 'learned', 0.6], 'one correction: a hint');
  await e.add(s2.queueId, { accountId: 'acc-kit' });
  const s3 = await e.stage(src('IMG_3003.pdf'));
  assert.equal(s3.guess.account.value, null, 'two corrections that disagree: no artist');
  assert.deepEqual(s3.guess.disputed, ['account']);
  assert.deepEqual([...s3.guess.ambiguous].sort(), ['acc-kit', 'acc-mel']);
  // Agreement builds back up: the newest must match the majority, 3 in 4 must agree.
  for (const n of [4, 5, 6]) {
    const s = await e.stage(src(`IMG_${n}00${n}.pdf`));
    await e.add(s.queueId, { accountId: 'acc-kit' });
  }
  const s7 = await e.stage(src('IMG_7007.pdf'));
  assert.equal(s7.guess.account.value, 'acc-kit');
  assert.ok(s7.guess.account.confidence < 0.9 && s7.guess.account.confidence > 0.6, `4 of 5 agree: ${s7.guess.account.confidence}`);
  // Three that agree, nothing against: the full 0.9.
  const { e: e2 } = engine();
  await e2.start();
  for (const n of [1, 2, 3]) {
    const s = await e2.stage(src(`scan_${n}.pdf`));
    await e2.add(s.queueId, { accountId: 'acc-zoe' });
  }
  const s4 = await e2.stage(src('scan_4.pdf'));
  assert.deepEqual([...acct(s4), s4.guess.account.confidence], ['acc-zoe', 'learned', 0.9]);
});

// ---- F3: nested pause --------------------------------------------------------------
test('F3: a second pause() resolves; work runs again only after the last resume()', async () => {
  const { e } = engine();
  await e.start();
  await e.pause();
  let done = false;
  const st = e.stage(src('q.pdf')).then((r) => { done = true; return r; });
  const second = await Promise.race([e.pause().then(() => 'resolved'), new Promise((r) => setTimeout(() => r('hung'), 500))]);
  assert.equal(second, 'resolved');
  e.resume();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(done, false, 'one pause still holds');
  e.resume();
  assert.equal((await st).ok, true);
  e.resume(); // an extra resume is harmless
  assert.equal((await e.stage(src('after.pdf'))).ok, true);
});

// ---- F4: expiry without a restart --------------------------------------------------
test('F4: rows expire after 7 days without a restart (on the idle purge and the sweep)', async () => {
  const { userData, e } = engine();
  await e.start();
  const a = await e.stage(src('waiting a.pdf'));
  const b = await e.stage(src('waiting b.pdf'));
  clock += 9 * DAY;
  assert.deepEqual(e.waiting(), [], 'expired rows are not listed');
  assert.equal((await e.add(a.queueId)).code, 'gone', 'and can’t be added');
  const p = await e.purgeAtIdle({ idle: true });
  assert.equal(p.expired, 2);
  assert.equal(ls(path.join(userData, 'files-intake', 'staged')).length, 0, 'staged copies deleted');
  assert.equal(db.prepare('SELECT status FROM intake_queue WHERE id = ?').get(b.queueId).status, 'discarded');
  const c = await e.stage(src('waiting c.pdf'));
  clock += 8 * DAY;
  assert.equal((await e.sweepOrphans()).expired, 1);
  assert.equal(db.prepare('SELECT status FROM intake_queue WHERE id = ?').get(c.queueId).status, 'discarded');
  clock = Date.parse('2026-10-01T12:00:00.000Z');
});

// ---- F5 / excellence: OLE ----------------------------------------------------------
test('F5: sniffing a 45 MB legacy Office file or docx never reads more than 4 MB at once', async () => {
  const watch = (buf) => {
    const s = { max: 0, total: 0 };
    s.src = { size: buf.length, readAt: async (pos, len) => { s.max = Math.max(s.max, len); s.total += len; return buf.subarray(pos, pos + len); } };
    return s;
  };
  const doc = watch(B.legacyOffice('doc', { padBytes: 45 * 1024 * 1024 }));
  assert.equal((await S.sniffSource(doc.src)).kind, 'doc');
  assert.ok(doc.max <= 4 * 1024 * 1024 && doc.total <= 8 * 1024 * 1024, `OLE reads: max ${doc.max}, total ${doc.total}`);
  const big = B.zip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', '<w:document/>'], ['word/media/big.bin', crypto.randomBytes(45 * 1024 * 1024)]]);
  const docx = watch(big);
  assert.equal((await S.sniffSource(docx.src)).kind, 'docx');
  assert.ok(docx.max <= 4 * 1024 * 1024, `docx max read ${docx.max}`);
});

test('excellence: password-protected .doc / .xls / .ppt are refused as password, open ones are added', async () => {
  for (const kind of ['doc', 'xls', 'ppt']) {
    const open = await S.sniffBuffer(B.legacyOffice(kind));
    assert.deepEqual([open.kind, open.allowed, !!open.encrypted], [kind, true, false]);
    const locked = await S.sniffBuffer(B.legacyOffice(kind, { encrypted: true }));
    assert.deepEqual([locked.kind, locked.allowed, locked.encrypted], [kind, false, true]);
  }
  const { e } = engine();
  await e.start();
  assert.equal((await e.stage(src('budget.xls', B.legacyOffice('xls', { encrypted: true })))).code, 'password');
  assert.equal((await e.stage(src('setlist.doc', B.legacyOffice('doc')))).ok, true);
});

// ---- F6 / F7: sniff honesty --------------------------------------------------------
test('F6: a text file that mentions %PDF- is text; a PDF behind binary junk is still a PDF', async () => {
  const md = await S.sniffBuffer(Buffer.from('# Notes\nThe header must be %PDF-1.7 for export.\n- item\n'), { name: 'notes.md' });
  assert.deepEqual([md.kind, md.allowed], ['md', true]);
  const junk = Buffer.concat([Buffer.from([0x00, 0x05, 0xc3, 0x10]), B.pdf('behind junk')]);
  assert.equal((await S.sniffBuffer(junk)).kind, 'pdf');
  const blank = Buffer.concat([Buffer.from('\r\n  '), B.pdf('behind blanks')]);
  assert.equal((await S.sniffBuffer(blank)).kind, 'pdf');
  const { e } = engine();
  await e.start();
  const r = await e.stage(src('notes.md', Buffer.from('# Notes\nThe header must be %PDF-1.7 for export.\n- item\n')));
  assert.deepEqual([r.ok, r.sniff.kind], [true, 'md']);
});

test('F7: an unknown ISO-BMFF brand (a Canon CR3 photo) is unsupported, not “link the release”', async () => {
  const cr3 = await S.sniffBuffer(B.ftyp('crx ', ['crx ', 'isom']));
  assert.deepEqual([cr3.kind, cr3.family, cr3.allowed], ['unknown', 'unknown', false]);
  for (const brand of ['isom', 'mp42', 'qt  ', 'M4V ', '3gp5', 'avc1']) assert.equal((await S.sniffBuffer(B.ftyp(brand))).family, 'video', brand);
  const { e } = engine();
  await e.start();
  const r = await e.stage(src('IMG_0001.CR3', B.ftyp('crx ', ['crx ', 'isom'])));
  assert.equal(r.code, 'unsupported');
  assert.doesNotMatch(r.reason, /release/);
});

// ---- F8: expandDrop ----------------------------------------------------------------
test('F8: expandDrop reports folders past the depth limit; truncated only when a file is left out', async () => {
  const { e } = engine();
  const deep = path.join(SRC, 'deep');
  let d = deep;
  for (let i = 0; i < 8; i += 1) { d = path.join(d, `l${i}`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `f${i}.txt`), 'x'); }
  const r = await e.expandDrop([deep]);
  assert.equal(r.files.length, 5, 'files up to 5 folders below the dropped one');
  assert.equal(r.tooDeep, 1);
  assert.equal(r.truncated, false);
  const many = path.join(SRC, 'many');
  fs.mkdirSync(many);
  for (let i = 0; i < 2000; i += 1) fs.writeFileSync(path.join(many, `f${String(i).padStart(4, '0')}.txt`), 'x');
  const exact = await e.expandDrop([many]);
  assert.deepEqual([exact.files.length, exact.truncated], [2000, false], 'exactly 2000 is not truncated');
  fs.writeFileSync(path.join(many, 'zz-one-more.txt'), 'x');
  const over = await e.expandDrop([many]);
  assert.deepEqual([over.files.length, over.truncated], [2000, true]);
  fs.rmSync(many, { recursive: true, force: true });
});

// ---- F10: boundaries and races -----------------------------------------------------
test('F10: exactly 50 MB is accepted, one byte more is refused', async () => {
  const { userData, e } = engine();
  await e.start();
  const head = B.pdf('fifty');
  const body = head.subarray(0, head.length - 6);
  const p = path.join(SRC, 'exact.pdf');
  const fd = fs.openSync(p, 'w');
  fs.writeSync(fd, Buffer.concat([body, Buffer.from('%')]), 0, body.length + 1, 0);
  fs.writeSync(fd, Buffer.from('\n%%EOF\n'), 0, 7, W.MAX_BYTES - 7);
  fs.closeSync(fd);
  assert.equal(fs.statSync(p).size, W.MAX_BYTES);
  const r = await e.stage(p);
  assert.equal(r.ok, true, r.code);
  await e.discard(r.queueId);
  fs.truncateSync(p, W.MAX_BYTES + 1);
  assert.equal((await e.stage(p)).code, 'too-big');
  fs.unlinkSync(p);
  assert.equal(ls(path.join(userData, 'files-intake', 'staged')).length, 0);
});

test('F10: a purge and an import of the same bytes at once lose nothing, in either order', async () => {
  const { userData, e } = engine();
  await e.start();
  const bytes = B.pdf(`shared ${crypto.randomUUID()}`);
  const a = await e.importFile(src('h.pdf', bytes));
  const blob = path.join(userData, 'files', a.storedPath);
  W.softDelete({ ids: [a.itemId] }, { db, now: now() });
  clock += 31 * DAY;
  const [pr, imp] = await Promise.all([e.purgeAtIdle({ idle: true }), e.importFile(src('h2.pdf', bytes))]);
  assert.equal(pr.purgedItems, 1);
  assert.equal(imp.ok, true);
  assert.ok(fs.existsSync(blob), 'the import re-placed the bytes after the purge');
  assert.equal((await e.diskIntegrity()).ok, true);
  const [imp2, pr2] = await Promise.all([e.importFile(src('h3.pdf', bytes), { addAnother: true }), e.purgeAtIdle({ idle: true })]);
  assert.equal(imp2.ok, true);
  assert.equal(pr2.purgedItems, 0);
  assert.ok(fs.existsSync(blob));
  assert.equal((await e.diskIntegrity()).ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE file_sha = ?').get(sha(bytes)).n, 2);
  clock = Date.parse('2026-10-01T12:00:00.000Z');
});

// ---- excellence ---------------------------------------------------------------------
test('excellence: one space check for a whole drop and a whole Add all, before any copy', async () => {
  let libraryFree = Infinity;
  let intakeFree = Infinity;
  const { userData, e } = engine({ freeBytes: async (dir) => (dir.endsWith('files') ? libraryFree : intakeFree) });
  await e.start();
  const paths = [1, 2, 3].map((i) => src(`batch ${i}.pdf`, Buffer.concat([B.pdf(`batch ${i} ${crypto.randomUUID()}`), Buffer.alloc(0)])));
  intakeFree = 100 * 1024 * 1024; // the margin only: no room for any of them
  const refused = await e.stageAll(paths);
  assert.equal(refused.code, 'no-space');
  assert.ok(refused.needBytes > 0 && /need .* MB/.test(refused.reason));
  assert.equal(ls(path.join(userData, 'files-intake', 'staged')).length, 0, 'nothing copied');
  intakeFree = Infinity;
  const ok = await e.stageAll(paths.concat(path.join(SRC, 'missing.pdf')));
  assert.deepEqual([ok.ok, ok.staged.length, ok.refused.map((r) => r.code)], [true, 3, ['not-found']]);
  libraryFree = 100 * 1024 * 1024;
  const all = await e.addAll();
  assert.deepEqual([all.ok, all.code, all.added.length], [false, 'no-space', 0]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM file_items').get().n, 0, 'none added halfway');
  assert.equal(e.waiting().length, 3, 'all still waiting');
  libraryFree = Infinity;
  assert.equal((await e.addAll()).added.length, 3);
});

test('excellence: a symlinked staged or blob folder can’t redirect a write outside userData', async () => {
  const outside = fs.mkdtempSync(path.join(TEST_BASE, 'outside-'));
  {
    const { userData, e } = engine();
    await e.start();
    const staged = path.join(userData, 'files-intake', 'staged');
    fs.rmSync(staged, { recursive: true });
    fs.symlinkSync(outside, staged);
    await assert.rejects(e.stage(src('x.pdf')), /escapes/);
    assert.deepEqual(ls(outside), []);
  }
  {
    const { userData, e } = engine();
    await e.start();
    const bytes = B.pdf(`redirect ${crypto.randomUUID()}`);
    const s = await e.stage(src('y.pdf', bytes));
    const rel = blobRel(sha(bytes));
    const aa = path.join(userData, 'files', rel.slice(0, 2));
    fs.mkdirSync(aa, { recursive: true });
    fs.symlinkSync(outside, path.join(aa, rel.slice(3, 5)));
    await assert.rejects(e.add(s.queueId), /escapes/);
    assert.deepEqual(ls(outside), [], 'nothing written through the link');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM file_items').get().n, 0, 'no row');
    assert.equal(e.waiting().length, 1, 'still waiting');
  }
});

test('excellence: a duplicate drop shows the waiting row’s name and guess, not the new name’s', async () => {
  const { e } = engine();
  await e.start();
  const bytes = B.pdf(`dup ${crypto.randomUUID()}`);
  const first = await e.stage(src('Elias Fry one sheet.pdf', bytes));
  const p = src('Zoe Lane one sheet.pdf', bytes);
  const second = await e.stage(p);
  assert.equal(second.duplicateOf, first.queueId);
  assert.equal(second.originalName, 'Elias Fry one sheet.pdf');
  assert.deepEqual(acct(second), ['acc-mel', 'name']);
  const added = await e.add(second.queueId);
  assert.equal(db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(added.itemId).account_id, 'acc-mel');
});
