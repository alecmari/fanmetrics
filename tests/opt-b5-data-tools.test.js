'use strict';

// 1.6 B5 "Tools" — correct a number (063 ledger + read-model seam, Undo) and
// pitch delete Undo. Runs on a TEMP COPY of the frozen clone fixture (the
// fixture itself is opened read-only and copied with VACUUM INTO).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b5-tools-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const tools = require('../electron/v2/write-models/data-tools');
const { deletePitchRows } = require('../electron/v2/write-models/data-fixes');
const { snapshotsFrom } = require('../electron/v2/read-models/_effective-snapshots');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadTrends } = require('../electron/v2/read-models/trends-read-model');
const V = require('../electron/shared/validate');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let _n = 0;
function freshClone() {
  closeDatabase();
  // Keep at most one clone (plus its backups/) on disk at a time.
  if (_n) { try { fs.rmSync(path.join(TEST_BASE, `clone-${_n}`), { recursive: true, force: true }); } catch (_) {} }
  _n++;
  const dest = path.join(TEST_BASE, `clone-${_n}`, 'fanmetrics.sqlite');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  return bootstrap(dest);
}

function backupsIn(tag) {
  const dir = path.join(TEST_BASE, `clone-${_n}`, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.includes(`-${tag}`));
}

function counts(db) {
  const out = {};
  for (const t of ['pitch_submissions', 'daily_snapshots', 'posts', 'corrections']) {
    out[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  }
  return out;
}

const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;

test('correct a number: backup first, every read model shows it, undo restores', { skip }, async () => {
  const db = freshClone();
  const cell = db.prepare(`
    SELECT s.account_id, s.platform_key, s.snapshot_date, s.followers
      FROM daily_snapshots s
      JOIN (SELECT account_id, platform_key, MAX(snapshot_date) AS d FROM daily_snapshots
             WHERE followers IS NOT NULL GROUP BY account_id, platform_key) m
        ON m.account_id = s.account_id AND m.platform_key = s.platform_key AND m.d = s.snapshot_date
     WHERE s.followers IS NOT NULL AND s.followers > 0
     ORDER BY s.followers DESC LIMIT 1`).get();
  assert.ok(cell, 'fixture has a follower reading');
  // A plausible value (trends drops implausible spikes), unique in the output.
  const CORR = cell.followers + 4321;
  const before = JSON.stringify(loadDashboard(cell.account_id));
  assert.equal(before.includes(String(CORR)), false);
  assert.equal(snapshotsFrom(db, 's'), 'daily_snapshots s', 'no active correction → plain table');

  const res = await tools.correctNumber({
    accountId: cell.account_id, platformKey: cell.platform_key, metric: 'followers',
    subjectDate: cell.snapshot_date, correctedValue: CORR, actor: 'Boss', reason: 'typo on capture',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.originalValue, cell.followers, 'original is read from the stored reading');
  assert.equal(backupsIn('pre-fix').length, 1, 'one pre-fix backup taken before the change');

  // The stored reading is untouched.
  const raw = db.prepare('SELECT followers FROM daily_snapshots WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?')
    .get(cell.account_id, cell.platform_key, cell.snapshot_date);
  assert.equal(raw.followers, cell.followers);
  // Logged.
  assert.ok(db.prepare("SELECT 1 FROM data_change_log WHERE change = ?").get(`tool_correct:${res.id}`));

  // Read models show the corrected value.
  assert.ok(JSON.stringify(loadDashboard(cell.account_id)).includes(String(CORR)), 'dashboard applies correction');
  const tp = loadTrends(cell.account_id).platforms.find((p) => p.platformKey === cell.platform_key);
  assert.equal(tp.currentValue, CORR, 'trends applies correction');
  const eff = db.prepare(`SELECT followers FROM ${snapshotsFrom(db, 's')} WHERE s.account_id = ? AND s.platform_key = ? AND s.snapshot_date = ?`)
    .get(cell.account_id, cell.platform_key, cell.snapshot_date);
  assert.equal(eff.followers, CORR);
  // Other platforms / days untouched: row count through the seam is identical.
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${snapshotsFrom(db)}`).get().n,
    db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots').get().n);

  const list = tools.listValueCorrections({ accountId: cell.account_id });
  assert.equal(list.rows[0].actor, 'Boss');
  assert.equal(list.rows[0].reason, 'typo on capture');
  assert.equal(list.rows[0].active, true);

  const undo = await tools.undoCorrection({ id: res.id, actor: 'Boss' });
  assert.equal(undo.ok, true);
  // fix16 corrections-r1-7: correction tools keep ONE pre-fix copy per day.
  // Undo still has its restore point (the day's copy, taken before the
  // correction), it just does not take a second full copy.
  assert.equal(backupsIn('pre-fix').length, 1, 'undo reuses the day\'s pre-fix copy');
  assert.ok(fs.existsSync(res.backupPath), 'the restore point undo relies on exists');
  assert.equal(JSON.stringify(loadDashboard(cell.account_id)), before, 'dashboard byte-identical after undo');
  assert.equal(loadTrends(cell.account_id).platforms.find((p) => p.platformKey === cell.platform_key).currentValue, cell.followers);
  assert.equal(tools.listValueCorrections({ accountId: cell.account_id }).rows[0].active, false, 'row kept, marked undone');
});

test('correct a number: refusals', { skip }, async () => {
  const db = freshClone();
  const cell = db.prepare('SELECT account_id, platform_key, snapshot_date, followers FROM daily_snapshots WHERE followers IS NOT NULL LIMIT 1').get();
  const same = await tools.correctNumber({ accountId: cell.account_id, platformKey: cell.platform_key, metric: 'followers', subjectDate: cell.snapshot_date, correctedValue: cell.followers });
  assert.equal(same.code, 'unchanged');
  const bad = await tools.correctNumber({ accountId: cell.account_id, platformKey: cell.platform_key, metric: 'payload_json', subjectDate: cell.snapshot_date, correctedValue: 1 });
  assert.equal(bad.code, 'invalid');
  assert.equal(backupsIn('pre-fix').length, 0, 'no backup for a refused change');
});

test('pitch delete → undo restores the exact rows', { skip }, async () => {
  const db = freshClone();
  const pitch = db.prepare('SELECT * FROM pitch_submissions ORDER BY id LIMIT 1').get();
  assert.ok(pitch, 'fixture has pitches');
  const before = counts(db);
  const del = await deletePitchRows({ accountId: pitch.account_id, pitchIds: [pitch.id] });
  assert.equal(del.ok, true);
  assert.equal(del.removed, 1);
  assert.match(del.undoToken, /^[a-f0-9]+$/);
  assert.equal(counts(db).pitch_submissions, before.pitch_submissions - 1);

  const res = await tools.restoreDeletedPitchRows({ undoToken: del.undoToken });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.restored, 1);
  assert.deepEqual(counts(db), before);
  assert.deepEqual({ ...db.prepare('SELECT * FROM pitch_submissions WHERE id = ?').get(pitch.id) }, { ...pitch });
  assert.ok(backupsIn('pre-fix').length >= 1, 'restore backed up first');
  const again = await tools.restoreDeletedPitchRows({ undoToken: del.undoToken });
  assert.equal(again.alreadyRestored, true);
});

test('pre-fix backups are out of nightly retention reach', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'v2', 'db', 'backup.js'), 'utf8');
  const m = /const NIGHTLY_FILE_RE = (\/.+\/);/.exec(src);
  assert.ok(m);
  // eslint-disable-next-line no-eval
  const re = eval(m[1]);
  assert.equal(re.test('20260930-101010-pre-fix.sqlite'), false);
  assert.equal(re.test('20260930-101010-nightly.sqlite'), true);
  assert.equal(tools.BACKUP_TAG, 'pre-fix');
});

test('IPC validation for the tools', () => {
  const acct = '11111111-1111-4111-8111-111111111111';
  assert.throws(() => V.validateCorrectNumberPayload(null));
  assert.throws(() => V.validateCorrectNumberPayload({ accountId: 'x', platformKey: 'instagram', metric: 'followers', subjectDate: '2026-01-01', correctedValue: 1 }));
  assert.throws(() => V.validateCorrectNumberPayload({ accountId: acct, platformKey: 'instagram', metric: 'payload_json', subjectDate: '2026-01-01', correctedValue: 1 }));
  assert.throws(() => V.validateCorrectNumberPayload({ accountId: acct, platformKey: 'instagram', metric: 'followers', subjectDate: '2026-1-1', correctedValue: 1 }));
  assert.throws(() => V.validateCorrectNumberPayload({ accountId: acct, platformKey: 'instagram', metric: 'followers', subjectDate: '2026-01-01', correctedValue: -1 }));
  assert.throws(() => V.validateCorrectNumberPayload({ accountId: acct, platformKey: 'Insta gram', metric: 'followers', subjectDate: '2026-01-01', correctedValue: 1 }));
  const ok = V.validateCorrectNumberPayload({ accountId: acct, platformKey: 'instagram', metric: 'followers', subjectDate: '2026-01-01', correctedValue: '12', reason: ' r ' });
  assert.equal(ok.correctedValue, 12);
  assert.equal(ok.reason, 'r');
  assert.equal(ok.actor, 'owner');
  assert.throws(() => V.validateUndoCorrectionPayload({ id: 0 }));
  assert.equal(V.validateUndoCorrectionPayload({ id: '7' }).id, 7);
  assert.throws(() => V.validateListCorrectionsPayload({ accountId: 'nope' }));
  assert.throws(() => V.validateRestorePitchRowsPayload({ undoToken: '../x' }));
  assert.equal(V.validateRestorePitchRowsPayload({ undoToken: 'abcdef012345' }).undoToken, 'abcdef012345');
});

test('IPC trio mirrors the new channels', () => {
  const C = require('../electron/ipc-contract');
  const V2 = (C.CHANNELS || C).V2;
  const pre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  const h = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  for (const k of ['FIXES_RESTORE_PITCH_ROWS', 'TOOLS_CORRECT_NUMBER', 'TOOLS_UNDO_CORRECTION', 'TOOLS_LIST_CORRECTIONS']) {
    assert.ok(V2[k], k);
    assert.ok(pre.includes(`${k}:`) && pre.includes(`'${V2[k]}'`), `preload mirrors ${k}`);
    assert.ok(h.includes(`CHANNELS.V2.${k}`), `handler for ${k}`);
  }
});

test('corrections travel in editions', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'v2', 'sync', 'edition-tables.js'), 'utf8');
  assert.match(src, /corrections:\s*\{/);
  void getDb;
});
