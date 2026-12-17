'use strict';

// 1.7 history import behind the drop sheet (README-drop §3): inspect / preview /
// commit / undo / list (electron/v2/import/history), and the 071 batch bookkeeping in
// import-mappings.js. Night run 2026-10-01, alignment gaps BG-1..BG-10.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-hist-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const M = require('../electron/v2/write-models/import-mappings');
const H = require('../electron/v2/import/history');
const P = require('../electron/v2/import/history/parse');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;
function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `h-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'Delia', NOW, NOW);
  for (const pk of ['instagram', 'facebook']) {
    db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)').run('a1', pk, pk, NOW, NOW);
  }
  return db;
}
function capture(db, day, followers, platformKey = 'instagram') {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES ('a1', ?, ?, ?, ?, ?, '{}')`).run(platformKey, platformKey, day, `${day}T15:00:00.000Z`, followers);
}
const csv = (lines) => Buffer.from(lines.join('\n'), 'utf8');
const count = (db, sql, ...a) => db.prepare(sql).get(...a).c;
const imported = (db) => count(db, "SELECT COUNT(*) AS c FROM daily_snapshots WHERE json_extract(payload_json, '$.source') = 'imported'");
const importNotes = (db) => count(db, "SELECT COUNT(*) AS c FROM journal_notes WHERE json_extract(payload_json, '$.source') = 'imported' AND json_extract(payload_json, '$.origin') = 'import'");
// Commit and undo need the sync role (they fail closed without it): tests run as the writer.
const ctx = (db, extra = {}) => ({ db, now: NOW, role: 'writer', ...extra });

// A file of 12 days, Mar 10-21 2025 (ISO dates, so the format is proven):
//   Mar 14-15 blank, Mar 17 '1.4K' (rounded), Mar 18 '12.5' following (rounded), notes on Mar 11
//   and Mar 14 (a blank day still keeps its note). Captures start Mar 19: Mar 19-20 are captured
//   (overlap, captured wins), Mar 21 has no capture but is in the captured era (never imported).
function scenario() {
  const db = fresh();
  capture(db, '2025-03-19', 999);
  capture(db, '2025-03-20', 1500);
  const lines = ['Date,Followers,Following,Posts,Notes'];
  const vals = {
    '2025-03-10': ['1000', '50', '10', ''], '2025-03-11': ['1010', '50', '10', 'Single out'],
    '2025-03-12': ['1020', '51', '10', ''], '2025-03-13': ['1030', '51', '11', ''],
    '2025-03-14': ['', '', '', 'Phone died'], '2025-03-15': ['', '', '', ''],
    '2025-03-16': ['1060', '52', '11', ''], '2025-03-17': ['1.4K', '52', '11', ''],
    '2025-03-18': ['1080', '12.5', '12', ''], '2025-03-19': ['1090', '53', '12', ''],
    '2025-03-20': ['1100', '53', '12', ''], '2025-03-21': ['1110', '54', '12', ''],
  };
  for (const [d, v] of Object.entries(vals)) lines.push([d, ...v].join(','));
  const mapping = { Date: 'date', Followers: 'followers', Following: 'following', Posts: 'total_posts', Notes: 'note' };
  return { db, buffer: csv(lines), name: 'delia_instagram_history.csv', mapping };
}

test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });

test('BG-1 inspect: separator, encoding, kinds, proven date format and auto-paired columns', () => {
  fresh();
  const win = Buffer.concat([Buffer.from('Datum;Abonn'), Buffer.from([0xE9]), Buffer.from('s;Notes\n13/03/2019;1.234;hi\n14/03/2019;1.240;\n')]);
  const out = H.inspect({ buffer: win, name: 'x.csv' }, { db: getDb() });
  assert.equal(out.separator, ';');
  assert.equal(out.encoding, 'windows-1252');
  assert.equal(out.columns[1].name, 'Abonnés');
  assert.equal(out.decimal, ',');
  assert.deepEqual(out.columns.map((c) => c.kind), ['date', 'number', 'text']);
  assert.deepEqual(out.columns[0].dateFormat, { fmt: 'DD/MM/YYYY', proven: true }, '13 cannot be a month');
  assert.equal(out.columns[0].suggested, 'date');
  assert.equal(out.rows, 2);
  assert.match(out.fileSha, /^[0-9a-f]{64}$/);

  const s = scenario();
  const cols = H.inspect({ buffer: s.buffer, name: s.name }, { db: s.db }).columns;
  assert.deepEqual(cols.map((c) => c.suggested), ['date', 'followers', 'following', 'total_posts', 'note']);
  assert.deepEqual(cols[1].samples, ['1000', '1010', '1020']);
});

test('BG-1 03/04 is never guessed: unproven until the owner picks a format', () => {
  const db = fresh();
  const buffer = csv(['Date,Followers', '03/04/2024,100', '04/05/2024,110']);
  const col = H.inspect({ buffer }, { db }).columns[0];
  assert.deepEqual(col.dateFormat, { fmt: 'MM/DD/YYYY', proven: false });
  const args = { buffer, accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } };
  assert.throws(() => H.previewHistory(args, { db }), (e) => e.code === 'date-format-needed');
  const dm = H.previewHistory({ ...args, options: { dateFormat: 'DD/MM/YYYY' } }, { db });
  assert.deepEqual([dm.from, dm.to], ['2024-04-03', '2024-05-04']);
  const md = H.previewHistory({ ...args, options: { dateFormat: 'MM/DD/YYYY' } }, { db });
  assert.deepEqual([md.from, md.to], ['2024-03-04', '2024-04-05']);
  // Both readings impossible in one file: not a date column at all.
  assert.equal(P.detectDateFormat(['13/01/2024', '01/13/2024']), null);
  assert.deepEqual(P.detectDateFormat(['01/13/2024', '02/01/2024']), { fmt: 'MM/DD/YYYY', proven: true });
});

test('BG-1 preview: overlap, blank, rounded, after-capture counts; writes nothing', () => {
  const s = scenario();
  const before = count(s.db, 'SELECT COUNT(*) AS c FROM daily_snapshots');
  const p = H.previewHistory({ buffer: s.buffer, name: s.name, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  assert.equal(p.existing, false);
  // 12 days: 2 captured (Mar 19-20), 2 blank (14-15), 1 uncaptured in the captured era (21) -> 7 added, 2 rounded.
  assert.deepEqual(
    [p.counts.added, p.counts.overlapKept, p.counts.blank, p.counts.rounded, p.counts.afterCapture, p.counts.notes],
    [7, 2, 2, 2, 1, 2],
  );
  assert.deepEqual(p.blankRanges, [{ from: '2025-03-14', to: '2025-03-15' }]);
  assert.equal(p.firstCaptureDay, '2025-03-19');
  assert.deepEqual([p.from, p.to], ['2025-03-10', '2025-03-18']);
  const states = new Set(p.rowsSample.map((r) => r.state));
  for (const st of ['added', 'rounded', 'captured-kept', 'blank']) assert.ok(states.has(st), `sample shows ${st}`);
  const kept = p.rowsSample.find((r) => r.state === 'captured-kept');
  assert.deepEqual([kept.day, kept.fileValue, kept.landsAs], ['2025-03-19', '1090', 999], 'file value struck, captured value kept');
  const r17 = p.rowsSample.find((r) => r.day === '2025-03-17');
  assert.deepEqual([r17.state, r17.fileValue, r17.landsAs], ['rounded', '1.4K', 1400]);
  const fol = p.series.followers;
  assert.ok(fol.some((x) => x.source === 'captured' && x.date === '2025-03-20'));
  assert.ok(fol.find((x) => x.date === '2025-03-17').exact === 'rounded');
  assert.equal(fol.some((x) => x.date === '2025-03-14'), false, 'a blank day is absent, never 0');
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM daily_snapshots'), before, 'preview rolled back');
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM import_batches'), 0);
  assert.equal(importNotes(s.db), 0);
});

test('BG-1/4/5 commit: counts equal the rows inserted; summary, rounded marks and notes land', () => {
  const s = scenario();
  const args = { buffer: s.buffer, name: s.name, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const p = H.previewHistory(args, ctx(s.db));
  const c = H.commitHistory(args, ctx(s.db));
  assert.equal(c.added, p.counts.added, 'the button promised what commit did');
  assert.equal(imported(s.db), c.added, 'and what is in the table');
  assert.deepEqual(c.counts, p.counts);
  assert.equal(importNotes(s.db), 2);
  assert.equal(count(s.db, "SELECT COUNT(*) AS c FROM journal_notes WHERE json_extract(payload_json, '$.importId') = ?", c.importId), 2);
  assert.equal(s.db.prepare("SELECT followers FROM daily_snapshots WHERE snapshot_date = '2025-03-19'").get().followers, 999, 'captured wins');
  assert.equal(count(s.db, "SELECT COUNT(*) AS c FROM daily_snapshots WHERE snapshot_date IN ('2025-03-14','2025-03-15','2025-03-21')"), 0);
  const r17 = s.db.prepare("SELECT followers, followers_source, payload_json FROM daily_snapshots WHERE snapshot_date = '2025-03-17'").get();
  assert.equal(r17.followers, 1400);
  assert.equal(r17.followers_source, null, 'an imported number ranks below every capture: the ≈ lives in payload.rounded');
  assert.deepEqual(JSON.parse(r17.payload_json), { source: 'imported', batchId: c.importId, rounded: { followers: true } });
  const r18 = JSON.parse(s.db.prepare("SELECT payload_json FROM daily_snapshots WHERE snapshot_date = '2025-03-18'").get().payload_json);
  assert.deepEqual(r18.rounded, { following: true }, 'BG-5: following carries its own ≈');
  const b = M.getBatch({ batchId: c.importId }, { db: s.db });
  assert.equal(b.platformKey, 'instagram');
  assert.deepEqual(
    { from: b.summary.from, to: b.summary.to, added: b.summary.added, overlapKept: b.summary.overlapKept, rounded: b.summary.rounded, blankRanges: b.summary.blankRanges, metrics: b.summary.metrics },
    { from: '2025-03-10', to: '2025-03-18', added: 7, overlapKept: 2, rounded: 2, blankRanges: [{ from: '2025-03-14', to: '2025-03-15' }], metrics: ['followers', 'following', 'total_posts'] },
  );
  const list = H.listHistory({ accountId: 'a1' }, { db: s.db, role: 'writer', writerName: 'Green Door Mac mini' });
  assert.deepEqual([list.imports.length, list.imports[0].id, list.writerName, list.canImport], [1, c.importId, 'Green Door Mac mini', true]);
});

test('BG-3 undo removes the imported days AND the import-tagged Journal notes', () => {
  const s = scenario();
  const c = H.commitHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  const u = H.undoHistory({ importId: c.importId }, ctx(s.db));
  assert.equal(u.partial, undefined);
  assert.equal(u.deleted, c.added + 2);
  assert.equal(imported(s.db), 0);
  assert.equal(importNotes(s.db), 0, 'zero import-tagged notes left');
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM daily_snapshots'), 2, 'the two captures stay');
  assert.equal(M.getBatch({ batchId: c.importId }, { db: s.db }).undone, true);
});

test('BG-2 a sync stamp or a column added later is not an edit: Undo still removes everything', () => {
  const s = scenario();
  const c = H.commitHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  s.db.exec("UPDATE daily_snapshots SET sync_synced_at = '2026-10-02T00:00:00.000Z'");
  s.db.exec('ALTER TABLE daily_snapshots ADD COLUMN later_col TEXT');
  s.db.exec("UPDATE daily_snapshots SET later_col = 'x'");
  const pre = M.undoPreview({ batchId: c.importId }, { db: s.db });
  assert.deepEqual([pre.edited, pre.deleted], [0, c.added + 2]);
  const u = H.undoHistory({ importId: c.importId }, ctx(s.db));
  assert.deepEqual([u.edited, u.partial], [0, undefined]);
  assert.equal(imported(s.db), 0);
});

test('BG-2/8 a capture on an imported day is kept, named kept-captured, and the import is only partly undone', () => {
  const s = scenario();
  const c = H.commitHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  s.db.prepare("UPDATE daily_snapshots SET followers = 1061, scraped_at = '2026-10-05T10:00:00.000Z', payload_json = '{}' WHERE snapshot_date = '2025-03-16'").run();
  const pre = M.undoPreview({ batchId: c.importId }, { db: s.db });
  assert.deepEqual([pre.edited, pre.keptCaptured], [1, 1]);
  assert.equal(pre.plan.find((x) => x.row.snapshot_date === '2025-03-16').fate, 'kept-captured');
  const u = H.undoHistory({ importId: c.importId }, ctx(s.db, { now: '2026-10-06T00:00:00.000Z' }));
  assert.deepEqual([u.ok, u.partial, u.code, u.kept], [true, true, 'undo-partial', 1]);
  const b = M.getBatch({ batchId: c.importId }, { db: s.db });
  assert.deepEqual([b.undone, b.partialUndoAt], [false, '2026-10-06T00:00:00.000Z'], 'never claims fully undone');
  assert.equal(s.db.prepare("SELECT followers FROM daily_snapshots WHERE snapshot_date = '2025-03-16'").get().followers, 1061);
  // A partly undone batch no longer blocks importing the file again.
  assert.equal(H.previewHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db)).existing, false);
});

test('BG-8 commit never writes on or after the first live capture, even into a capture gap', () => {
  const s = scenario();
  H.commitHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  assert.equal(count(s.db, "SELECT COUNT(*) AS c FROM daily_snapshots WHERE snapshot_date >= '2025-03-19' AND json_extract(payload_json, '$.source') = 'imported'"), 0);
});

test('BG-9 the same file into another platform is a new import; into the same one it is "already imported"', () => {
  const s = scenario();
  const args = { buffer: s.buffer, name: s.name, accountId: 'a1', mapping: s.mapping };
  const ig = H.commitHistory({ ...args, platformKey: 'instagram' }, ctx(s.db));
  const fb = H.previewHistory({ ...args, platformKey: 'facebook' }, ctx(s.db));
  assert.equal(fb.existing, false);
  assert.equal(fb.counts.added, 10, 'facebook has no captures: every non-blank day lands');
  const again = H.previewHistory({ ...args, platformKey: 'instagram' }, ctx(s.db));
  assert.deepEqual([again.existing, again.batch.id, again.batch.summary.added], [true, ig.importId, 7]);
  assert.throws(() => H.commitHistory({ ...args, platformKey: 'instagram' }, ctx(s.db)), (e) => e.code === 'already-imported' && e.batch.id === ig.importId);
  assert.equal(H.commitHistory({ ...args, platformKey: 'facebook' }, ctx(s.db)).added, 10);
});

test('BG-10 a reader Mac cannot import or undo; list names the writer from the sync identity', () => {
  const s = scenario();
  const args = { buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const reader = ctx(s.db, { role: 'reader', writerName: 'Green Door Mac mini' });
  assert.throws(() => H.commitHistory(args, reader), (e) => e.code === 'reader-mac' && /Green Door Mac mini/.test(e.message));
  assert.equal(imported(s.db), 0);
  const c = H.commitHistory(args, ctx(s.db, { role: 'off' }));
  assert.throws(() => H.undoHistory({ importId: c.importId }, reader), (e) => e.code === 'reader-mac');
  const list = H.listHistory({}, reader);
  assert.deepEqual([list.writerName, list.canImport], ['Green Door Mac mini', false]);
  assert.equal(H.listHistory({}, { db: s.db }).writerName, null, 'never a hard-coded name');
});

test('BG-7 the mapping keeps platform, date format, sheet and decimal; a re-drop is answered from it', () => {
  const s = scenario();
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Followers'], mapping: { Date: 'date', Followers: 'followers' }, options: { dateFormat: 'YY' } }, { db: s.db }), /date format/);
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Followers'], mapping: { Date: 'date', Followers: 'followers' }, options: { decimal: ';' } }, { db: s.db }), /decimal/);
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Followers'], mapping: { Date: 'date', Followers: 'followers' }, options: { platformKey: 'Insta gram' } }, { db: s.db }), /Unknown account/);
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Followers'], mapping: { Date: 'date', Followers: 'followers' }, options: { colour: 'red' } }, { db: s.db }), /Unknown import option/);
  H.commitHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  const hit = M.lookupMapping({ headers: ['Notes', 'posts', 'Date', 'Followers', 'Following'] }, { db: s.db });
  assert.deepEqual(hit.options, { platformKey: 'instagram', dateFormat: 'YYYY-MM-DD', decimal: '.' });
  assert.equal(hit.accountId, 'a1');
  const again = H.inspect({ buffer: s.buffer }, { db: s.db });
  assert.equal(again.remembered.options.platformKey, 'instagram');
  assert.deepEqual(again.columns.map((c) => c.suggested), ['date', 'followers', 'following', 'total_posts', 'note']);
});

test('BG-1 a long file is inserted in MAX_ROWS_PER_CALL chunks and every day lands', () => {
  const db = fresh();
  const lines = ['Date,Followers'];
  const start = Date.UTC(2005, 0, 1);
  const N = M.MAX_ROWS_PER_CALL + 37;
  for (let i = 0; i < N; i += 1) lines.push(`${new Date(start + i * 86400000).toISOString().slice(0, 10)},${100 + i}`);
  const c = H.commitHistory({ buffer: csv(lines), accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } }, ctx(db));
  assert.equal(c.added, N);
  assert.equal(imported(db), N);
  assert.equal(M.getBatch({ batchId: c.importId }, { db }).rowCount, N);
});

// ── a tiny XLSX built in the test (stored + deflated parts) ──────────────────
function zip(files) {
  const locals = [];
  const central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = zlib.deflateRawSync(raw);
    const nm = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, data);
    central.push(ch, nm);
    off += lh.length + nm.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('BG-1 XLSX: values only (a formula reads as its saved value), date cells, sheet choice', () => {
  const db = fresh();
  const buf = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Notes" sheetId="1" r:id="rId1"/><sheet name="IG &amp; more" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Date</t></si><si><t>Followers</t></si><si><r><t>hel</t></r><r><t>lo</t></r></si></sst>',
    'xl/styles.xml': '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
      + '<row r="2"><c r="A2" s="1"><v>43537</v></c><c r="B2"><v>1000</v></c></row>'
      + '<row r="3"><c r="A3" s="1"><v>43538</v></c><c r="B3"><f>B2+10</f><v>1010</v></c></row>'
      + '<row r="4"><c r="A4" s="1"><v>43539</v></c><c r="B4"><f>B3+10</f></c></row>'
      + '</sheetData></worksheet>',
  });
  const first = H.inspect({ buffer: buf, name: 'h.xlsx' }, { db });
  assert.deepEqual([first.format, first.sheets, first.sheet], ['xlsx', ['Notes', 'IG & more'], 'Notes']);
  const ins = H.inspect({ buffer: buf, name: 'h.xlsx', sheet: 'IG & more' }, { db });
  assert.deepEqual(ins.columns[0].samples, ['2019-03-13', '2019-03-14', '2019-03-15']);
  assert.deepEqual(ins.columns[1].samples, ['1000', '1010'], 'formula with no saved value is empty, never evaluated');
  const p = H.previewHistory({ buffer: buf, name: 'h.xlsx', accountId: 'a1', platformKey: 'instagram',
    mapping: { Date: 'date', Followers: 'followers' }, options: { sheet: 'IG & more' } }, ctx(db));
  assert.deepEqual([p.counts.added, p.counts.blank, p.from], [2, 1, '2019-03-13']);
});

test('parseCount: K/M and non-integers are rounded, junk is invalid, blank is blank', () => {
  assert.deepEqual(P.parseCount('1.4K'), { value: 1400, rounded: true });
  assert.deepEqual(P.parseCount('2M'), { value: 2000000, rounded: true });
  assert.deepEqual(P.parseCount('1,234'), { value: 1234, rounded: false });
  assert.deepEqual(P.parseCount('1.234', ','), { value: 1234, rounded: false });
  assert.deepEqual(P.parseCount('1,5K', ','), { value: 1500, rounded: true });
  assert.deepEqual(P.parseCount(''), { value: null, rounded: false });
  assert.equal(P.parseCount('12,34'), null, 'not a thousands group');
  assert.equal(P.parseCount('-5'), null);
  assert.deepEqual(P.parseCount('n/a'), { value: null, rounded: false, placeholder: true }, 'a placeholder is blank');
  assert.equal(P.parseCount('abc'), null);
});

// ── revision 1: the critic's repros, kept as permanent tests ─────────────────

const MAP = { Date: 'date', Followers: 'followers' };
const into = (db, buffer, extra = {}) => ({ buffer, accountId: 'a1', platformKey: 'instagram', mapping: MAP, ...extra });

test('F1 nothing lands on or after today, even with no capture yet; a later capture beats an imported K figure', () => {
  const db = fresh();
  const buffer = csv(['Date,Followers', '2026-09-28,1000', '2026-09-29,1.1K', '2026-09-30,1150', '2026-10-01,1.2K', '2026-10-02,1200', '2062-01-01,5']);
  const p = H.previewHistory(into(db, buffer), ctx(db));
  assert.deepEqual([p.counts.added, p.counts.future, p.importableThrough, p.to], [3, 3, '2026-09-30', '2026-09-30']);
  assert.deepEqual(p.skipped.future, [{ from: '2026-10-01', to: '2026-10-02' }, { from: '2062-01-01', to: '2062-01-01' }]);
  const c = H.commitHistory(into(db, buffer), ctx(db));
  assert.equal(count(db, "SELECT COUNT(*) AS c FROM daily_snapshots WHERE snapshot_date >= '2026-10-01'"), 0, 'today and 2062 are refused');
  assert.equal(M.getBatch({ batchId: c.importId }, { db }).summary.importableThrough, '2026-09-30');
  // A capture that ever lands on an imported day (here an unlabelled one) replaces the number.
  const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
  upsertDailySnapshot({ accountId: 'a1', platformKey: 'instagram', snapshotDate: '2026-09-29', scrapedAt: '2026-10-01T18:00:00.000Z', snapshot: { followers: 1137 } });
  const r = db.prepare("SELECT followers, followers_source FROM daily_snapshots WHERE snapshot_date = '2026-09-29'").get();
  assert.deepEqual([r.followers, r.followers_source], [1137, null], 'captured wins over the imported 1.1K');
  const pre = M.undoPreview({ batchId: c.importId }, { db });
  assert.equal(pre.plan.find((x) => x.row.snapshot_date === '2026-09-29').fate, 'kept-captured');
});

test('F1 "today" is the America/Chicago day of ctx.now, not the UTC day', () => {
  const db = fresh();
  const buffer = csv(['Date,Followers', '2026-09-30,1000', '2026-10-01,1010']);
  // 03:00 UTC on Oct 2 is still Oct 1 in Chicago: Oct 1 is today, so only Sep 30 lands.
  const p = H.previewHistory(into(db, buffer), ctx(db, { now: '2026-10-02T03:00:00.000Z' }));
  assert.deepEqual([p.counts.added, p.counts.future, p.importableThrough], [1, 1, '2026-09-30']);
});

test('F2 the decimal mark is read from the mapped number columns only; an ambiguous file asks', () => {
  // Repro G: a US file; one Notes cell '2,50' must not turn 1,234 into 1.
  let db = fresh();
  const us = csv(['Date,Followers,Notes', '2025-03-01,"1,234",', '2025-03-02,"1,250","2,50"']);
  const g = H.previewHistory(into(db, us, { mapping: { ...MAP, Notes: 'note' } }), ctx(db));
  assert.equal(g.decimal, '.');
  assert.deepEqual(g.series.followers.map((x) => [x.value, x.exact || 'exact']), [[1234, 'exact'], [1250, 'exact']]);
  assert.equal(H.inspect({ buffer: us }, { db }).decimal, '.');
  // Repro A: a tab file with dot thousands could be 12.345 or 12,345: refused until chosen.
  db = fresh();
  const tsv = Buffer.from('Date\tFollowers\n2024-01-01\t12.345\n2024-01-02\t12.400\n', 'utf8');
  const ins = H.inspect({ buffer: tsv, name: 'x.tsv' }, { db });
  assert.deepEqual([ins.decimalProven, ins.columns[1].decimal], [false, { mark: '.', proven: false }]);
  assert.throws(() => H.previewHistory(into(db, tsv, { name: 'x.tsv' }), ctx(db)), (e) => e.code === 'decimal-needed');
  const eu = H.previewHistory(into(db, tsv, { name: 'x.tsv', options: { decimal: ',' } }), ctx(db));
  assert.deepEqual([eu.counts.added, eu.counts.rounded, eu.series.followers[0].value], [2, 0, 12345]);
  // One cell that can only be a decimal settles the whole column.
  assert.deepEqual(P.detectDecimal(['12.345', '12.5'], { separator: '\t' }), { mark: '.', proven: true });
  assert.deepEqual(P.detectDecimal(['1.234,5'], { separator: '\t' }), { mark: ',', proven: true });
  assert.deepEqual(P.detectDecimal(['1,234,567'], { separator: '\t' }), { mark: '.', proven: true });
  assert.deepEqual(P.detectDecimal(['12.5', '12,5'], { separator: '\t' }), { mark: null, proven: false }, 'both marks as decimals: ask');
  assert.deepEqual(P.detectDecimal(['12.345'], { format: 'xlsx' }), { mark: '.', proven: true }, 'XLSX numbers are machine values');
  assert.throws(() => H.previewHistory(into(db, tsv, { name: 'x.tsv', options: { decimal: ';' } }), ctx(db)), /decimal mark/);
});

test('F3 a blank cell on a captured day, or in the captured era, is never "blank in file"', () => {
  const db = fresh();
  capture(db, '2025-03-05', 900);
  const buffer = csv(['Date,Followers', '2025-03-01,800', '2025-03-02,', '2025-03-05,', '2025-03-06,', '2025-03-07,950']);
  const p = H.previewHistory(into(db, buffer), ctx(db));
  assert.deepEqual(p.blankRanges, [{ from: '2025-03-02', to: '2025-03-02' }]);
  assert.deepEqual([p.counts.blank, p.counts.overlapKept, p.counts.afterCapture, p.counts.added], [1, 1, 2, 1]);
  assert.deepEqual(p.skipped.afterCapture, [{ from: '2025-03-06', to: '2025-03-07' }]);
  assert.equal(p.rowsSample.find((r) => r.day === '2025-03-05').state, 'captured-kept');
  assert.equal(p.importableThrough, '2025-03-04');
});

test('F6 spreadsheet placeholders ("-", "n/a", "—") are blank days, not invalid ones', () => {
  const db = fresh();
  const p = H.previewHistory(into(db, csv(['Date,Followers', '2025-03-01,800', '2025-03-02,-', '2025-03-03,n/a', '2025-03-04,—', '2025-03-05,810'])), ctx(db));
  assert.deepEqual([p.counts.blank, p.counts.invalid, p.counts.added], [3, 0, 2]);
  assert.deepEqual(p.blankRanges, [{ from: '2025-03-02', to: '2025-03-04' }]);
});

test('F7 the first capture day is the account-history firstLiveDay (CT day of the first scrape)', () => {
  const db = fresh();
  // Scraped 21:00 CT on Mar 4, stored under the machine's Mar 5 date key.
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES ('a1', 'instagram', 'instagram', '2025-03-05', '2025-03-05T03:00:00.000Z', 900, '{}')`).run();
  const { loadAccountHistory } = require('../electron/v2/read-models/account-history-read-model');
  const live = loadAccountHistory('a1', { db }).accounts.find((a) => a.platformKey === 'instagram').history.firstLiveDay;
  const p = H.previewHistory(into(db, csv(['Date,Followers', '2025-03-03,800', '2025-03-04,810'])), ctx(db));
  assert.deepEqual([p.firstCaptureDay, live], ['2025-03-04', '2025-03-04'], 'the two screens agree');
  assert.deepEqual([p.counts.added, p.counts.afterCapture], [1, 1]);
});

test('F8 UTF-16 files with a byte-order mark read like UTF-8 ones', () => {
  const db = fresh();
  const text = 'Date,Abonnés\n2025-03-01,800\n2025-03-02,810\n';
  const le = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(text, 'utf16le')]);
  const ins = H.inspect({ buffer: le, name: 'u16.csv' }, { db });
  assert.deepEqual([ins.encoding, ins.columns[1].name, ins.columns[1].suggested], ['utf-16le', 'Abonnés', null]);
  const p = H.previewHistory(into(db, le, { name: 'u16.csv', mapping: { Date: 'date', 'Abonnés': 'followers' } }), ctx(db));
  assert.deepEqual([p.counts.added, p.series.followers.map((x) => x.value)], [2, [800, 810]]);
});

test('F8 an XLSX saved in the 1904 date system reads its days correctly', () => {
  const db = fresh();
  const buf = zip({
    'xl/workbook.xml': '<workbook><workbookPr date1904="1"/><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Followers</t></is></c></row>'
      + '<row r="2"><c r="A2" s="1"><v>41000</v></c><c r="B2"><v>1000</v></c></row>'
      + '<row r="3"><c r="A3" s="1"><v>41001</v></c><c r="B3"><v>12.345</v></c></row>'
      + '</sheetData></worksheet>',
  });
  const p = H.previewHistory(into(db, buf, { name: 'h.xlsx' }), ctx(db));
  assert.deepEqual([p.from, p.to], ['2016-04-02', '2016-04-03']);
  assert.equal(p.decimal, '.', 'an XLSX number is a machine value, never ambiguous');
});

test('F8 an edited imported note is kept-changed; a second undo of a partial batch stays partial; re-import says kept-earlier', () => {
  const s = scenario();
  const c = H.commitHistory({ buffer: s.buffer, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  s.db.prepare("UPDATE journal_notes SET body = 'Single out (edited)' WHERE scope_ref = '2025-03-11'").run();
  const pre = M.undoPreview({ batchId: c.importId }, { db: s.db });
  assert.equal(pre.plan.find((x) => x.table === 'journal_notes' && x.row.scope_ref === '2025-03-11').fate, 'kept-changed');
  const u1 = H.undoHistory({ importId: c.importId }, ctx(s.db, { now: '2026-10-06T00:00:00.000Z' }));
  assert.deepEqual([u1.code, u1.kept, u1.keptCaptured], ['undo-partial', 1, 0]);
  assert.equal(importNotes(s.db), 1, 'only the edited note stays');
  const u2 = H.undoHistory({ importId: c.importId }, ctx(s.db, { now: '2026-10-07T00:00:00.000Z' }));
  assert.deepEqual([u2.code, u2.deleted, u2.kept], ['undo-partial', 0, 1], 'never claims fully undone');
  assert.equal(M.getBatch({ batchId: c.importId }, { db: s.db }).undone, false);

  // Repro D: a day an earlier, partly undone import kept is named for what it is.
  const db = fresh();
  const buffer = csv(['Date,Followers', '2025-03-01,800', '2025-03-02,810']);
  const first = H.commitHistory(into(db, buffer), ctx(db));
  db.prepare("UPDATE daily_snapshots SET followers = 811 WHERE snapshot_date = '2025-03-02'").run();
  assert.equal(H.undoHistory({ importId: first.importId }, ctx(db, { now: '2026-10-06T00:00:00.000Z' })).code, 'undo-partial');
  const again = H.commitHistory(into(db, buffer), ctx(db));
  assert.deepEqual([again.added, again.counts.keptEarlier, again.counts.alreadyImported], [1, 1, 0]);
  assert.deepEqual(again.skipped.keptEarlier, [{ from: '2025-03-02', to: '2025-03-02' }]);
});

// ── Round 2 critic repros (N1-N7) and the excellence items ─────────────────

test('N1 the separator never proves a reading that turns every ambiguous count into a fraction', () => {
  // Case A: a comma CSV of 12.345-shaped counts. Could be 12,345 (EU thousands) or 12.345: ask.
  let db = fresh();
  const a = csv(['Date,Followers', '2025-01-01,12.345', '2025-01-02,12.400', '2025-01-03,13.001']);
  assert.throws(() => H.previewHistory(into(db, a), ctx(db)), (e) => e.code === 'decimal-needed');
  assert.equal(H.inspect({ buffer: a }, { db }).decimalProven, false);
  assert.deepEqual(H.previewHistory(into(db, a, { options: { decimal: ',' } }), ctx(db)).series.followers.map((x) => x.value), [12345, 12400, 13001]);
  // Case I: a semicolon CSV of 1,234-shaped counts. Never read as 1 and 1: ask.
  db = fresh();
  const i = Buffer.from('Date;Followers\n2025-01-01;1,234\n2025-01-02;1,250\n', 'utf8');
  assert.throws(() => H.previewHistory(into(db, i), ctx(db)), (e) => e.code === 'decimal-needed');
  assert.deepEqual(H.previewHistory(into(db, i, { options: { decimal: '.' } }), ctx(db)).series.followers.map((x) => x.value), [1234, 1250]);
  // The table: [cells, separator] -> what detectDecimal may prove.
  const T = [
    [['1,234', '1,250'], ',', { mark: '.', proven: true }], // US Excel quoted thousands
    [['1.234', '1.250'], ';', { mark: ',', proven: true }], // EU thousands
    [['12.345', '12.400'], ',', { mark: '.', proven: false }], // case A
    [['1,234', '1,250'], ';', { mark: '.', proven: false }], // case I
    [['1,234', '1.250'], ',', { mark: '.', proven: false }], // both shapes: ask
    [['1,234', '1.250'], ';', { mark: '.', proven: false }],
    [['12.345'], '\t', { mark: '.', proven: false }],
    [['1,234'], '|', { mark: '.', proven: false }],
    [['1234', '1250'], '\t', { mark: '.', proven: true }], // no marks: nothing to misread
    [['12.345', '12.5'], ',', { mark: '.', proven: true }], // a cell that proves wins
    [['1.234', '1,5'], ',', { mark: ',', proven: true }],
    [['1.234.567'], ';', { mark: ',', proven: true }],
    [['1,234,567'], ',', { mark: '.', proven: true }],
    [['1.4K', '1.234K'], ',', { mark: '.', proven: true }],
    [['1,234K'], ';', { mark: '.', proven: false }],
  ];
  for (const [cells, sep, want] of T) assert.deepEqual(P.detectDecimal(cells, { separator: sep }), want, `${cells.join(' ')} sep ${JSON.stringify(sep)}`);
});

test('N2 after a partial undo the batch is not live and its summary describes only what is left', () => {
  // Case K: 5 days (2 blank); a capture lands on Jan 5; Undo removes the rest.
  const db = fresh();
  const buffer = csv(['Date,Followers', '2025-01-01,800', '2025-01-02,', '2025-01-03,', '2025-01-04,1.1K', '2025-01-05,830']);
  const c = H.commitHistory(into(db, buffer), ctx(db));
  assert.deepEqual([c.summary.added, c.summary.blankRanges.length], [3, 1]);
  db.prepare(`UPDATE daily_snapshots SET followers = 835, scraped_at = '2026-10-03T15:00:00.000Z', payload_json = '{}'
              WHERE snapshot_date = '2025-01-05'`).run();
  const u = H.undoHistory({ importId: c.importId }, ctx(db, { now: '2026-10-04T00:00:00.000Z' }));
  assert.deepEqual([u.code, u.deleted, u.kept, u.keptCaptured], ['undo-partial', 2, 1, 1]);
  const [b] = H.listHistory({ accountId: 'a1' }, ctx(db)).imports;
  assert.deepEqual([b.undone, b.live, b.summary.status], [false, false, 'partly-undone']);
  assert.deepEqual([b.summary.added, b.summary.blank, b.summary.blankRanges, b.summary.from, b.summary.rounded], [0, 0, [], null, 0]);
  assert.deepEqual([b.summary.keptRows, b.summary.keptCaptured], [1, 1]);
  assert.equal(count(db, "SELECT COUNT(*) AS c FROM daily_snapshots WHERE json_extract(payload_json, '$.batchId') = ?", c.importId), 0);

  // A kept day that is still the import's (edited, not captured) is what the summary counts.
  const db2 = fresh();
  const c2 = H.commitHistory(into(db2, buffer), ctx(db2));
  db2.prepare("UPDATE daily_snapshots SET followers = 1101 WHERE snapshot_date = '2025-01-04'").run();
  H.undoHistory({ importId: c2.importId }, ctx(db2, { now: '2026-10-04T00:00:00.000Z' }));
  const s2 = M.getBatch({ batchId: c2.importId }, { db: db2 }).summary;
  assert.deepEqual([s2.added, s2.from, s2.to, s2.rounded, s2.blankRanges], [1, '2025-01-04', '2025-01-04', 1, []]);
  assert.equal(H.listHistory({}, ctx(db2)).imports[0].live, false);
  assert.equal(H.listHistory({}, ctx(fresh())).imports.length, 0);
});

test('N3 re-dropping an updated sheet adds only its new notes; undoing it leaves the first import\'s notes', () => {
  const db = fresh();
  const NMAP = { ...MAP, Notes: 'note' };
  const v1 = csv(['Date,Followers,Notes', '2025-01-01,800,Single out', '2025-01-02,810,']);
  const v2 = csv(['Date,Followers,Notes', '2025-01-01,800,Single out', '2025-01-02,810,', '2025-01-03,820,Tour starts']);
  const c1 = H.commitHistory(into(db, v1, { mapping: NMAP }), ctx(db));
  assert.equal(c1.counts.notes, 1);
  const p2 = H.previewHistory(into(db, v2, { mapping: NMAP }), ctx(db));
  assert.deepEqual([p2.counts.notes, p2.counts.notesSkipped, p2.skipped.notes], [1, 1, [{ from: '2025-01-01', to: '2025-01-01' }]]);
  const c2 = H.commitHistory(into(db, v2, { mapping: NMAP }), ctx(db));
  assert.deepEqual([c2.counts.alreadyImported, c2.added, c2.counts.notes, c2.counts.notesSkipped], [2, 1, 1, 1]);
  assert.equal(count(db, "SELECT COUNT(*) AS c FROM journal_notes WHERE scope_ref = '2025-01-01'"), 1, 'one note per day');
  H.undoHistory({ importId: c2.importId }, ctx(db));
  assert.deepEqual(db.prepare("SELECT scope_ref FROM journal_notes WHERE deleted_at IS NULL ORDER BY scope_ref").all().map((r) => r.scope_ref), ['2025-01-01']);
  // The owner's own hand-typed note with the same words counts as already there too.
  const db2 = fresh();
  db2.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at)
               VALUES ('n1', 'a1', 'date', '2025-01-01', ' Single out ', ?, ?)`).run(NOW, NOW);
  assert.deepEqual(H.previewHistory(into(db2, v1, { mapping: NMAP }), ctx(db2)).counts.notesSkipped, 1);
});

test('N4 a commit that lands nothing leaves no batch and never blocks a later import', () => {
  const db = fresh();
  capture(db, '2025-01-01', 700);
  const buffer = csv(['Date,Followers', '2025-02-01,800', '2025-02-02,810']);
  assert.throws(() => H.commitHistory(into(db, buffer), ctx(db)), (e) => e.code === 'nothing-to-import');
  assert.equal(H.listHistory({}, ctx(db)).imports.length, 0);
  assert.throws(() => H.commitHistory(into(db, buffer), ctx(db)), (e) => e.code === 'nothing-to-import', 'not "already-imported"');
  assert.equal(imported(db), 0);
});

test('N5 commit and undo fail closed when the sync role is missing or unknown', () => {
  const db = fresh();
  const buffer = csv(['Date,Followers', '2025-02-01,800']);
  for (const role of [undefined, null, '', 'unknown']) {
    assert.throws(() => H.commitHistory(into(db, buffer), { db, now: NOW, role }), (e) => e.code === 'role-unknown', String(role));
  }
  assert.equal(H.listHistory({}, { db }).canImport, false);
  const c = H.commitHistory(into(db, buffer), ctx(db, { role: 'off' }));
  assert.throws(() => H.undoHistory({ importId: c.importId }, { db, now: NOW }), (e) => e.code === 'role-unknown');
  assert.equal(imported(db), 1);
  assert.equal(H.undoHistory({ importId: c.importId }, ctx(db, { role: 'off' })).deleted, 1);
});

test('N7 every note that does not land is counted: dated today or later, bad date, duplicate day', () => {
  const db = fresh();
  const buffer = csv(['Date,Followers,Notes', '2025-01-01,800,ok', '2025-01-01,800,dup day', 'not a date,1,bad',
    '2026-10-01,900,today', '2026-10-05,900,ahead']);
  const p = H.previewHistory(into(db, buffer, { mapping: { ...MAP, Notes: 'note' } }), ctx(db));
  assert.deepEqual([p.counts.notes, p.counts.notesSkipped], [1, 4]);
  assert.deepEqual(p.skipped.notes, [{ from: '2025-01-01', to: '2025-01-01' }, { from: '2026-10-01', to: '2026-10-01' }, { from: '2026-10-05', to: '2026-10-05' }]);
  assert.equal(p.summary.notesSkipped, 4);
});

test('excellence: an old backfill row is "backfilled", not an import the owner could Undo', () => {
  const db = fresh();
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES ('a1', 'instagram', 'instagram', '2025-01-02', '2025-01-02T12:00:00.000Z', 805, '{"source":"workbook-backfill"}')`).run();
  const p = H.previewHistory(into(db, csv(['Date,Followers', '2025-01-01,800', '2025-01-02,810'])), ctx(db));
  assert.deepEqual([p.counts.added, p.counts.backfilled, p.counts.alreadyImported], [1, 1, 0]);
  assert.deepEqual(p.skipped.backfilled, [{ from: '2025-01-02', to: '2025-01-02' }]);
  assert.equal(p.rowsSample.find((r) => r.day === '2025-01-02').state, 'backfilled');
});

test('excellence: commit refuses "plan-changed" when a capture lands between preview and commit', () => {
  const db = fresh();
  const buffer = csv(['Date,Followers', '2025-01-01,800', '2025-01-02,810']);
  const p = H.previewHistory(into(db, buffer), ctx(db));
  assert.equal(p.planHash, H.previewHistory(into(db, buffer), ctx(db)).planHash, 'stable');
  capture(db, '2025-01-02', 811);
  assert.throws(() => H.commitHistory(into(db, buffer, { planHash: p.planHash }), ctx(db)), (e) => e.code === 'plan-changed');
  assert.equal(H.listHistory({}, ctx(db)).imports.length, 0);
  const p2 = H.previewHistory(into(db, buffer), ctx(db));
  assert.equal(H.commitHistory(into(db, buffer, { planHash: p2.planHash }), ctx(db)).added, 1);
});

test('excellence: a time-only XLSX style ("h:mm", "mm:ss", built-in 20) is not a date style', () => {
  const db = fresh();
  const styles = '<styleSheet><numFmts count="3"><numFmt numFmtId="164" formatCode="h:mm"/><numFmt numFmtId="165" formatCode="[h]:mm:ss"/>'
    + '<numFmt numFmtId="166" formatCode="mmm d, yyyy"/></numFmts>'
    + '<cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="166"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="20"/></cellXfs></styleSheet>';
  const buf = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Followers</t></is></c></row>'
      + '<row r="2"><c r="A2" s="1"><v>45658</v></c><c r="B2" s="2"><v>1000</v></c></row>'
      + '<row r="3"><c r="A3" s="1"><v>45659</v></c><c r="B3" s="3"><v>1010</v></c></row>'
      + '<row r="4"><c r="A4" s="1"><v>45660</v></c><c r="B4" s="4"><v>1020</v></c></row>'
      + '</sheetData></worksheet>',
  });
  const p = H.previewHistory(into(db, buf, { name: 't.xlsx' }), ctx(db));
  assert.deepEqual([p.from, p.to, p.counts.invalid], ['2025-01-01', '2025-01-03', 0]);
  assert.deepEqual(p.series.followers.map((x) => x.value), [1000, 1010, 1020]);
});

// ── FT-IMPORT rev1: the import critic's repros (round 1, R1-R8), as permanent tests ──

const { snapshotsFrom } = require('../electron/v2/read-models/_effective-snapshots');
const PV = require('../electron/v2/import/history/preview');
const CR_BASE = ['Date,Followers,Notes', '2025-01-01,1000,', '2025-01-02,12.3K,', '2025-01-03,1020,', '2025-01-04,,', '2025-01-05,—,'];
const CR_MAP = { Date: 'date', Followers: 'followers', Notes: 'note' };
const crInto = (buffer, extra = {}) => ({ buffer, name: 'a.csv', accountId: 'a1', platformKey: 'instagram', mapping: CR_MAP, ...extra });
function correct(db, day, from, to, metric = 'followers') {
  db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
              VALUES ('value', 'a1', 'instagram', ?, ?, ?, ?, ?)`).run(metric, day, from, to, NOW);
}

test('R1/F1 undo refuses while a value correction sits on an imported day, names the day, and changes nothing', () => {
  const db = fresh();
  const c = H.commitHistory(crInto(csv(CR_BASE)), ctx(db));
  assert.equal(c.added, 3);
  correct(db, '2025-01-01', 1000, 1005);
  const pre = M.undoPreview({ batchId: c.importId }, ctx(db));
  assert.deepEqual(pre.corrected, [{ platformKey: 'instagram', day: '2025-01-01', metrics: ['followers'] }]);
  assert.equal(pre.plan.find((p) => p.row.snapshot_date === '2025-01-01').fate, 'blocked-corrected');
  assert.throws(() => H.undoHistory({ importId: c.importId }, ctx(db)), (e) => e.code === 'undo-corrected'
    && e.days.join() === '2025-01-01' && /Revert that correction first/.test(e.message) && /2025-01-01/.test(e.message));
  assert.equal(imported(db), 3, 'nothing was deleted');
  assert.equal(M.getBatch({ batchId: c.importId }, ctx(db)).live, true, 'the batch is still undoable');
  const eff = db.prepare(`SELECT followers FROM ${snapshotsFrom(db, 's')} WHERE snapshot_date = '2025-01-01'`).get();
  assert.equal(eff.followers, 1005, 'the correction still has its day');
  // Reverting the correction lets Undo run, and it removes every imported row.
  db.prepare("UPDATE corrections SET reverted_at = ? WHERE subject_date = '2025-01-01'").run(NOW);
  const u = H.undoHistory({ importId: c.importId }, ctx(db));
  assert.deepEqual([u.deleted, u.edited, !!u.partial, imported(db)], [3, 0, false, 0]);
});

test('R3/F4 a later backfill of columns the import never wrote does not turn Undo into a partial no-op', () => {
  const db = fresh();
  const c = H.commitHistory(crInto(csv(CR_BASE)), ctx(db));
  const cols = JSON.parse(db.prepare("SELECT row_json FROM import_batch_rows WHERE table_name = 'daily_snapshots' LIMIT 1").get().row_json).map((p) => p[0]);
  for (const c2 of ['followers_source', 'followers_displayed', 'engagement_rate', 'sync_synced_at', 'avg_views']) assert.ok(!cols.includes(c2), `${c2} is not recorded`);
  assert.ok(cols.includes('id') && cols.includes('followers') && cols.includes('scraped_at'), 'the key and the written values are');
  db.exec("UPDATE daily_snapshots SET followers_source = 'unknown' WHERE followers_source IS NULL");
  db.exec('UPDATE daily_snapshots SET followers_displayed = followers, engagement_rate = 0.5');
  const u = H.undoHistory({ importId: c.importId }, ctx(db));
  assert.deepEqual([u.deleted, u.edited, !!u.partial, u.code, imported(db)], [3, 0, false, undefined, 0]);
});

test('R3/F4 an edit to an imported value is still an edit (Undo keeps it)', () => {
  const db = fresh();
  const c = H.commitHistory(crInto(csv(CR_BASE)), ctx(db));
  db.exec("UPDATE daily_snapshots SET followers = 1001 WHERE snapshot_date = '2025-01-01'");
  const u = H.undoHistory({ importId: c.importId }, ctx(db));
  assert.deepEqual([u.deleted, u.edited, u.code], [2, 1, 'undo-partial']);
});

test('R5a/F5 a ";" file with a quoted multi-line note is split on ";" (quote-aware detection)', () => {
  const t = P.readTable(Buffer.from('Date;Followers;Notes\n2025-01-01;1.234;"line1\nline2"\n2025-01-02;1.240;ok\n'), { name: 'x.csv' });
  assert.equal(t.separator, ';');
  assert.deepEqual(t.headers, ['Date', 'Followers', 'Notes']);
  assert.deepEqual(t.rows, [['2025-01-01', '1.234', 'line1\nline2'], ['2025-01-02', '1.240', 'ok']]);
  // A quoted ';' inside a ',' file does not make it a ';' file.
  const t2 = P.readTable(Buffer.from('Date,Followers,Notes\n2025-01-01,10,"a;b;c"\n2025-01-02,11,"d;e"\n'), { name: 'x.csv' });
  assert.deepEqual([t2.separator, t2.rows[0][2]], [',', 'a;b;c']);
  // CRLF + BOM + a quoted thousands group.
  const t3 = P.readTable(Buffer.from('﻿Date,Followers\r\n2025-01-01,"1,234"\r\n'), { name: 'x.csv' });
  assert.deepEqual([t3.headers, t3.rows], [['Date', 'Followers'], [['2025-01-01', '1,234']]]);
});

test('F5 options.separator overrides detection, end to end; a bad override is refused', () => {
  const db = fresh();
  const buf = Buffer.from('Date|Followers\n2025-01-01|1000\n2025-01-02|1010\n');
  assert.equal(P.readTable(buf, { name: 'x.csv', separator: '|' }).separator, '|');
  assert.throws(() => P.readTable(buf, { name: 'x.csv', separator: ':' }), (e) => e.code === 'bad-separator');
  const ins = H.inspect({ buffer: buf, name: 'x.csv', separator: '|' }, ctx(db));
  assert.deepEqual(ins.columns.map((c) => c.name), ['Date', 'Followers']);
  const c = H.commitHistory({ buffer: buf, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' }, options: { separator: '|' } }, ctx(db));
  assert.equal(c.added, 2);
  assert.equal(M.lookupMapping({ headers: ['Date', 'Followers'] }, ctx(db)).options.separator, '|', 'remembered with the mapping');
});

test('R5b/F6 an unclosed quote refuses with malformed-quote and the line it opened on', () => {
  const buf = Buffer.from('Date,Followers\n2025-01-01,"1000\n2025-01-02,1010\n2025-01-03,1020\n');
  assert.throws(() => P.readTable(buf, { name: 'x.csv' }), (e) => e.code === 'malformed-quote' && e.line === 2 && /line 2/.test(e.message));
  // A quoted cell that runs on for hundreds of lines (a stray quote closed far away) refuses too.
  const lines = ['Date,Followers,Notes', '2025-01-01,1,"oops'];
  for (let i = 0; i < 300; i += 1) lines.push(`2025-02-${String((i % 28) + 1).padStart(2, '0')},${i},`);
  lines.push('2025-03-01,2,"end"');
  assert.throws(() => P.readTable(Buffer.from(lines.join('\n')), { name: 'x.csv' }), (e) => e.code === 'malformed-quote' && e.line === 2);
  // A quote inside a field (5" single) is literal, not malformed.
  assert.deepEqual(P.readTable(Buffer.from('Date,Notes\n2025-01-01,the 7" single\n'), { name: 'x.csv' }).rows, [['2025-01-01', 'the 7" single']]);
});

test('R5c/F10 an Excel "sep=;" first line names the separator and is not the header', () => {
  const t = P.readTable(Buffer.from('sep=;\r\nDate;Followers\r\n2025-01-01;1000\r\n'), { name: 'x.csv' });
  assert.deepEqual([t.separator, t.headers, t.rows], [';', ['Date', 'Followers'], [['2025-01-01', '1000']]]);
});

test('R5f/F7 Excel serial dates in a CSV: proven by a date header, asked about otherwise, never a count', () => {
  assert.equal(P.detectDateFormat(['45292', '45293', '45294']), null, 'bare numbers with no date header are not dates');
  assert.deepEqual(P.detectDateFormat(['45292', '45293'], { header: 'Date' }), { fmt: 'EXCEL_SERIAL', proven: true });
  assert.deepEqual(P.detectDateFormat(['45292', '45293'], { allowSerial: true }), { fmt: 'EXCEL_SERIAL', proven: false });
  assert.equal(P.parseDay('45292', 'EXCEL_SERIAL'), '2024-01-01');
  assert.equal(P.parseDay('45292.75', 'EXCEL_SERIAL'), '2024-01-01');
  assert.equal(P.parseDay('1234', 'EXCEL_SERIAL'), null);
  const db = fresh();
  const dated = csv(['Date,Followers', '45292,1000', '45293,1010']);
  const ins = H.inspect({ buffer: dated, name: 'x.csv' }, ctx(db));
  assert.deepEqual([ins.columns[0].kind, ins.columns[0].suggested, ins.columns[1].kind], ['date', 'date', 'number']);
  const p = H.previewHistory({ buffer: dated, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } }, ctx(db));
  assert.deepEqual([p.from, p.to, p.dateFormat], ['2024-01-01', '2024-01-02', 'EXCEL_SERIAL']);
  // A followers column of 45,000-ish counts is a count, not a day.
  const counts = H.inspect({ buffer: csv(['When,Followers', '2024-01-01,45292', '2024-01-02,45300']), name: 'x.csv' }, ctx(db));
  assert.deepEqual([counts.columns[1].kind, counts.columns[1].suggested], ['number', 'followers']);
  // A mapped day column whose header does not say date: the sheet asks, then imports.
  const odd = csv(['Tick,Followers', '45292,1000', '45293,1010']);
  const args = { buffer: odd, name: 'y.csv', accountId: 'a1', platformKey: 'facebook', mapping: { Tick: 'date', Followers: 'followers' } };
  assert.throws(() => H.previewHistory(args, ctx(db)), (e) => e.code === 'date-format-needed');
  assert.equal(H.commitHistory({ ...args, options: { dateFormat: 'EXCEL_SERIAL' } }, ctx(db)).added, 2);
});

test('F7 a General-format XLSX date column (no date style) is read as Excel serial days', () => {
  const db = fresh();
  const buf = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Followers</t></is></c></row>'
      + '<row r="2"><c r="A2"><v>45658</v></c><c r="B2"><v>1000</v></c></row>'
      + '<row r="3"><c r="A3"><v>45659</v></c><c r="B3"><v>1010</v></c></row>'
      + '</sheetData></worksheet>',
  });
  const p = H.previewHistory(into(db, buf, { name: 't.xlsx' }), ctx(db));
  assert.deepEqual([p.from, p.to, p.dateFormat], ['2025-01-01', '2025-01-02', 'EXCEL_SERIAL']);
});

test('F8 detect guesses the artist and platform from the file name, with a confidence; remembered wins', () => {
  const db = fresh();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a2', 'Elias Thorne', NOW, NOW);
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, username, created_at, updated_at) VALUES (?,?,?,?,?,?)').run('a2', 'instagram', 'instagram', '@eliasthornemax', NOW, NOW);
  const buf = csv(['Date,Followers', '2025-01-01,1000']);
  const g = H.inspect({ buffer: buf, name: 'delia_instagram_history.csv' }, ctx(db));
  assert.deepEqual(g.suggestedAccount, { accountId: 'a1', platformKey: 'instagram', confidence: 0.8, why: 'name+platform' });
  const fb = H.inspect({ buffer: buf, name: 'Delia FB export.csv' }, ctx(db));
  assert.deepEqual([fb.suggestedAccount.accountId, fb.suggestedAccount.platformKey], ['a1', 'facebook']);
  const h = H.inspect({ buffer: buf, name: 'eliasthornemax-2024.csv' }, ctx(db));
  assert.deepEqual(h.suggestedAccount, { accountId: 'a2', platformKey: 'instagram', confidence: 0.9, why: 'handle' });
  const nameOnly = H.inspect({ buffer: buf, name: 'delia.csv' }, ctx(db));
  assert.deepEqual([nameOnly.suggestedAccount.accountId, nameOnly.suggestedAccount.platformKey, nameOnly.suggestedAccount.confidence], ['a1', null, 0.5], 'two Delia accounts: the platform is asked');
  assert.equal(H.inspect({ buffer: buf, name: 'instagram.csv' }, ctx(db)).suggestedAccount, null, 'two artists on Instagram: ask');
  assert.equal(H.inspect({ buffer: buf, name: 'data.csv' }, ctx(db)).suggestedAccount, null);
  // Column confidence: header 0.8; after a commit the remembered mapping is 1, with its account.
  assert.deepEqual(g.columns.map((c) => [c.suggested, c.confidence, c.why]), [['date', 0.8, 'header'], ['followers', 0.8, 'header']]);
  H.commitHistory({ buffer: buf, name: 'data.csv', accountId: 'a2', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } }, ctx(db));
  const r = H.inspect({ buffer: buf, name: 'delia_instagram_history.csv' }, ctx(db));
  assert.deepEqual(r.suggestedAccount, { accountId: 'a2', platformKey: 'instagram', confidence: 1, why: 'remembered' });
  assert.deepEqual(r.columns.map((c) => [c.confidence, c.why]), [[1, 'remembered'], [1, 'remembered']]);
  // A day column no header names is still found, at low confidence.
  const k = H.inspect({ buffer: csv(['When,Followers', '2025-01-01,1', '2025-01-02,2']), name: 'x.csv' }, ctx(db));
  assert.deepEqual([k.columns[0].suggested, k.columns[0].confidence, k.columns[0].why], ['date', 0.4, 'kind']);
});

test('R7/F9 the engine mirrors both halves of canWriteOwnerData', () => {
  const db = fresh();
  const buf = csv(CR_BASE);
  for (const extra of [{ collectRole: 'reader' }, { canWriteOwnerData: false }, { role: 'reader' }]) {
    assert.throws(() => H.commitHistory(crInto(buf), ctx(db, extra)), (e) => e.code === 'reader-mac', JSON.stringify(extra));
  }
  assert.throws(() => H.commitHistory(crInto(buf), { db, now: NOW }), (e) => e.code === 'role-unknown');
  assert.equal(H.listHistory({}, ctx(db, { collectRole: 'reader' })).canImport, false);
  const c = H.commitHistory(crInto(buf), ctx(db, { collectRole: 'writer', canWriteOwnerData: true }));
  assert.throws(() => H.undoHistory({ importId: c.importId }, ctx(db, { collectRole: 'reader' })), (e) => e.code === 'reader-mac');
  assert.equal(imported(db), 3);
});

test('F11/F3 one import source label on both tables; rounded metrics are readable through the corrections seam', () => {
  const db = fresh();
  H.commitHistory(crInto(csv([...CR_BASE.slice(0, 3), '2025-01-03,1020,launch day'])), ctx(db));
  const srcs = db.prepare(`SELECT DISTINCT json_extract(payload_json, '$.source') AS s FROM daily_snapshots
                           UNION SELECT DISTINCT json_extract(payload_json, '$.source') FROM journal_notes`).all().map((r) => r.s);
  assert.deepEqual(srcs, [PV.IMPORT_SOURCE]);
  assert.ok(PV.IMPORT_SOURCES.includes(PV.IMPORT_SOURCE));
  correct(db, '2025-01-03', 1020, 1021); // the seam is active: rounding must survive it
  const rows = db.prepare(`SELECT snapshot_date, followers, ${PV.IMPORT_PROVENANCE.approxSql('s')} AS approx, ${PV.IMPORT_PROVENANCE.importedSql('s')} AS imp
                             FROM ${snapshotsFrom(db, 's')} ORDER BY snapshot_date`).all();
  assert.deepEqual(rows.map((r) => [r.snapshot_date, r.followers, r.approx, r.imp]),
    [['2025-01-01', 1000, null, 1], ['2025-01-02', 12300, 'followers', 1], ['2025-01-03', 1021, null, 1]]);
  // Captured data always wins: no imported row carries a followers_source a capture's 039 guard could lose to.
  assert.equal(count(db, 'SELECT COUNT(*) AS c FROM daily_snapshots WHERE followers_source IS NOT NULL'), 0);
});

// ── FT-IMPORT rev2: the round-2 critic's repros (N1-N3), as permanent tests ──

test('N1 a stray quote that closes later refuses (malformed-quote), never swallowing the rows between', () => {
  const db = fresh();
  // The critic's repro: the quote opens on line 2 and closes mid-cell on line 4.
  const buf = Buffer.from('Date,Followers\n2025-01-01,"1000\n2025-01-02,1010\n2025-01-03,"1020"\n2025-01-04,1030');
  assert.throws(() => P.readTable(buf, { name: 'x.csv' }), (e) => e.code === 'malformed-quote' && e.line === 2 && /line 2/.test(e.message));
  assert.throws(() => H.previewHistory({ buffer: buf, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } }, ctx(db)),
    (e) => e.code === 'malformed-quote');
  // RFC-valid but impossible: a newline inside a mapped count column.
  const inCount = Buffer.from('Date,Followers\n2025-01-01,"1000\n2025-01-02,1010"\n2025-01-03,1020\n');
  assert.throws(() => H.previewHistory({ buffer: inCount, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } }, ctx(db)),
    (e) => e.code === 'malformed-quote' && e.line === 2);
  // A stray in the note column that closes right before a separator: its extra lines are dated rows.
  const inNote = Buffer.from('Date,Followers,Notes\n2025-01-01,1000,"oops\n2025-01-02,1010,ok"\n2025-01-03,1020,\n');
  assert.throws(() => H.commitHistory(crInto(inNote), ctx(db)), (e) => e.code === 'malformed-quote' && e.line === 2);
  assert.equal(imported(db), 0, 'nothing landed');
  // A real multi-line note still imports, every row kept.
  const ok = Buffer.from('Date,Followers,Notes\n2025-01-01,1000,"Tour starts\nsold out, 3 nights"\n2025-01-02,1010,\n');
  assert.equal(H.commitHistory(crInto(ok), ctx(db)).added, 2);
  // Spaces after a closing quote are fine; text after it is not.
  assert.deepEqual(P.readTable(Buffer.from('Date,Notes\n2025-01-01,"a, b"  \n'), { name: 'x.csv' }).rows, [['2025-01-01', 'a, b']]);
  assert.throws(() => P.readTable(Buffer.from('Date,Notes\n2025-01-01,"a" b\n'), { name: 'x.csv' }), (e) => e.code === 'malformed-quote');
});

test('N1 fuzz: with random stray quotes, every file either refuses or keeps every row', () => {
  const db = fresh();
  let seed = 0x5eed;
  const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const notes = ['', '', 'ok', '"a, b"', '"two\nlines"', 'launch'];
  let refused = 0;
  let kept = 0;
  for (let k = 0; k < 600; k += 1) {
    const rows = 4 + Math.floor(rnd() * 8);
    const withNotes = rnd() < 0.6;
    const lines = [withNotes ? 'Date,Followers,Notes' : 'Date,Followers'];
    for (let i = 0; i < rows; i += 1) {
      const cells = [`2025-01-${String(i + 1).padStart(2, '0')}`, String(1000 + i * 10)];
      if (withNotes) cells.push(notes[Math.floor(rnd() * notes.length)]);
      lines.push(cells.join(','));
    }
    let body = lines.join('\n');
    const head = lines[0].length + 1;
    for (let s = 0, m = 1 + Math.floor(rnd() * 2); s < m; s += 1) {
      const at = head + Math.floor(rnd() * (body.length - head + 1));
      body = `${body.slice(0, at)}"${body.slice(at)}`;
    }
    const buffer = Buffer.from(body);
    const mapping = withNotes ? CR_MAP : { Date: 'date', Followers: 'followers' };
    let threw = null;
    try {
      H.previewHistory({ buffer, name: 'f.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db));
    } catch (e) { threw = e; }
    if (threw) {
      assert.ok(threw.code, `a refusal always has a code: ${threw.message}`);
      refused += 1;
      continue;
    }
    // Not refused: no row was swallowed into another. Every file row is still a row of
    // its own, starting with its day (a quote landing inside a date leaves that row as a
    // counted bad date; a quote splitting a note adds a counted bad-date row, never a loss).
    const t = P.readTable(buffer, { name: 'f.csv' });
    assert.ok(t.rows.length >= rows, JSON.stringify(body));
    for (let i = 0; i < rows; i += 1) {
      const d = `2025-01-${String(i + 1).padStart(2, '0')}`;
      assert.ok(t.rows.some((r) => r[0].replace(/"/g, '').startsWith(d)), `${d} is its own row: ${JSON.stringify(body)}`);
    }
    kept += 1;
  }
  assert.ok(refused > 50 && kept > 50, `both paths exercised (${refused} refused, ${kept} kept)`);
});

test('N3 a quote after leading spaces opens the field; Excel d-mmm-yy dates read', () => {
  const t = P.readTable(Buffer.from('Date, Followers, Notes\n2025-01-01, 1000, "a, b"\n'), { name: 'x.csv' });
  assert.deepEqual([t.headers, t.rows], [['Date', 'Followers', 'Notes'], [['2025-01-01', '1000', 'a, b']]]);
  assert.deepEqual(P.detectDateFormat(['2-Jan-25', '3-Jan-25']), { fmt: 'D MMM YYYY', proven: true });
  assert.equal(P.parseDay('2-Jan-25', 'D MMM YYYY'), '2025-01-02');
  assert.equal(P.parseDay('2 January 2025', 'D MMM YYYY'), '2025-01-02');
});

const { correctedCol } = require('../electron/v2/read-models/_effective-snapshots');
test('N2 a corrected (typed, exact) value is never ≈ through the seam', () => {
  const db = fresh();
  H.commitHistory(crInto(csv(CR_BASE)), ctx(db));
  correct(db, '2025-01-02', 12300, 12345);
  const rows = db.prepare(`SELECT snapshot_date, followers, ${PV.IMPORT_PROVENANCE.approxSeamSql(db, 's')} AS approx,
                                  ${PV.IMPORT_PROVENANCE.approxSql('s', correctedCol(db, 's'))} AS approx2, ${PV.IMPORT_PROVENANCE.approxSql('s')} AS raw
                             FROM ${snapshotsFrom(db, 's')} WHERE snapshot_date = '2025-01-02'`).get();
  assert.deepEqual([rows.followers, rows.approx, rows.approx2, rows.raw], [12345, null, null, 'followers']);
  db.prepare("UPDATE corrections SET reverted_at = ? WHERE subject_date = '2025-01-02'").run(NOW);
  const back = db.prepare(`SELECT followers, ${PV.IMPORT_PROVENANCE.approxSeamSql(db, 's')} AS approx FROM ${snapshotsFrom(db, 's')} WHERE snapshot_date = '2025-01-02'`).get();
  assert.deepEqual([back.followers, back.approx], [12300, 'followers'], 'reverted: the rounded figure is ≈ again');
  assert.throws(() => PV.IMPORT_PROVENANCE.approxSql('s; DROP TABLE x'), /column name/);
});

test('port: a captured day the owner corrected shows the corrected value as kept, and on the captured line', () => {
  const s = scenario();
  correct(s.db, '2025-03-19', 999, 1001);
  const p = H.previewHistory({ buffer: s.buffer, name: s.name, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping }, ctx(s.db));
  const kept = p.rowsSample.find((r) => r.day === '2025-03-19');
  assert.deepEqual([kept.state, kept.landsAs], ['captured-kept', 1001], 'the kept figure is the one the app shows');
  assert.equal(p.series.followers.find((x) => x.source === 'captured' && x.date === '2025-03-19').value, 1001);
});
