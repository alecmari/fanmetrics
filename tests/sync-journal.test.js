'use strict';

// Release 18 sync safety net (wave 0): electron/v2/sync/sync-journal.js —
// append-only JSONL, capped with rotation, every message redacted and cut.
// Temp directories only; no Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSyncJournal, cleanEntry, MAX_LINES, FILE_NAME, ROTATED_NAME } = require('../electron/v2/sync/sync-journal');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sync-journal-')); }
function lines(file) { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch (_) { return []; } }

test('lives at <userData>/editions/sync-journal.jsonl and appends one JSON line per record', () => {
  const base = tmp();
  try {
    const j = createSyncJournal({ userDataDir: base, now: () => Date.parse('2026-10-27T10:00:00Z') });
    assert.equal(j.file, path.join(base, 'editions', FILE_NAME));
    assert.equal(j.record({ kind: 'publish', code: 'E_EDITION_SHRINK', partition: 'artist:acct-1', seq: 7, detail: { lost: 120, pct: 12.5 }, message: 'held' }).ok, true);
    j.record({ kind: 'apply', partition: 'org', seq: '8' });
    const ls = lines(j.file);
    assert.equal(ls.length, 2);
    const first = JSON.parse(ls[0]);
    assert.deepEqual(first, { at: '2026-10-27T10:00:00.000Z', kind: 'publish', code: 'E_EDITION_SHRINK', partition: 'artist:acct-1', seq: 7, detail: { lost: 120, pct: 12.5 }, message: 'held' });
    assert.equal(JSON.parse(ls[1]).seq, 8);
    const t = j.tail(5);
    assert.equal(t.length, 2);
    assert.equal(t[1].kind, 'apply', 'tail is oldest first');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('caps the live file at MAX_LINES and rotates to .1; tail reads across both', () => {
  const base = tmp();
  try {
    assert.equal(MAX_LINES, 500);
    const j = createSyncJournal({ userDataDir: base });
    for (let i = 0; i < 1203; i += 1) j.record({ kind: 'apply', seq: i });
    const live = lines(j.file);
    const old = lines(path.join(base, 'editions', ROTATED_NAME));
    assert.ok(live.length <= 500, `live ${live.length}`);
    assert.equal(old.length, 500);
    assert.equal(live.length, 203);
    assert.equal(JSON.parse(live[live.length - 1]).seq, 1202);
    assert.equal(JSON.parse(old[0]).seq, 500, 'the older rotation was replaced');
    const t = j.tail(300);
    assert.equal(t.length, 300);
    assert.equal(t[0].seq, 903);
    assert.equal(t[299].seq, 1202);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('a fresh journal object counts the existing file before rotating', () => {
  const dir = tmp();
  try {
    const a = createSyncJournal({ dir, maxLines: 5 });
    for (let i = 0; i < 4; i += 1) a.record({ kind: 'apply', seq: i });
    const b = createSyncJournal({ dir, maxLines: 5 });
    b.record({ kind: 'apply', seq: 4 });
    b.record({ kind: 'apply', seq: 5 });
    assert.equal(lines(b.file).length, 1);
    assert.equal(lines(b.rotatedFile).length, 5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('message is redacted and cut to 200 chars; newlines flattened', () => {
  const secret = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
  const e = cleanEntry({ kind: 'publish', message: `refused Authorization: Bearer ${secret}\nline two ${'x'.repeat(400)}` }, 'T');
  assert.ok(!e.message.includes(secret), e.message);
  assert.ok(!e.message.includes('\n'));
  assert.ok(e.message.length <= 200);
  const e2 = cleanEntry({ message: `apikey=sk-ant-abcdefghijklmnopqrstuvwxyz0123456789` }, 'T');
  assert.ok(!/sk-ant-abcdefghijklmnop/.test(e2.message), e2.message);
});

test('detail keeps only small flat values; bad fields fall back to null', () => {
  const e = cleanEntry({
    kind: 'Bad Kind!', code: 'not-a-code', partition: '../../etc', seq: -1,
    detail: { lost: 5, ok: true, none: null, nested: { a: 1 }, list: [1], inf: Infinity, 'bad key': 1, label: 'y'.repeat(100), huge: 'z'.repeat(1000) },
  }, 'T');
  assert.equal(e.kind, 'note');
  assert.equal(e.code, null);
  assert.equal(e.partition, null);
  assert.equal(e.seq, null);
  assert.equal(e.message, null);
  assert.deepEqual(Object.keys(e.detail).sort(), ['label', 'lost', 'none', 'ok']);
  assert.equal(e.detail.label.length, 64);
  const many = {};
  for (let i = 0; i < 30; i += 1) many[`k${i}`] = i;
  assert.equal(Object.keys(cleanEntry({ detail: many }, 'T').detail).length, 12);
  assert.equal(cleanEntry({ seq: true }, 'T').seq, null);
  assert.equal(cleanEntry({ partition: 'artist:acct-1:spotify' }, 'T').partition, 'artist:acct-1:spotify');
});

test('record never throws when the directory cannot be written', () => {
  const base = tmp();
  try {
    const blocker = path.join(base, 'file');
    fs.writeFileSync(blocker, 'x');
    const j = createSyncJournal({ dir: path.join(blocker, 'editions') });
    assert.deepEqual(j.record({ kind: 'apply' }), { ok: false, code: 'E_JOURNAL_WRITE' });
    assert.deepEqual(j.tail(3), []);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
