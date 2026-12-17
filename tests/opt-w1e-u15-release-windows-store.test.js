// 2026-09-25 optimize-16 w1e (unit 1.5): migration 059 (release_windows +
// chart_hidden_spans), the release-window write/read models and the G-FB
// hidden-span write model. Store-integrity checklist: re-runnable, additive
// only, FKs (CASCADE to accounts), no startup block on a bad row, nothing
// converted from Campaign mode, the suggestion never saved.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-w1e-u15-rw');
installElectronStub(BASE);
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase } = require('../electron/v2/db/index');
const rwW = require('../electron/v2/write-models/release-windows');
const rwR = require('../electron/v2/read-models/release-windows-read-model');
const spans = require('../electron/v2/write-models/chart-hidden-spans');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

const SQL_059 = fs.readFileSync(path.join(__dirname, '..', 'electron/v2/db/schema/059_release_windows.sql'), 'utf8');
// The real clone: SA_CLONE_DB, else the w1e session's scratchpad profile
// (audit fix L6 2026-09-25). Never opened in place — see copyClone below.
const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_CLONE_DB
  || CLONE_DB;
const NOW = '2026-09-25T15:00:00.000Z'; // Central day 2026-09-25

let n = 0;
function db() { n += 1; return freshDb(BASE, `rw-${n}.sqlite`); }
function seedAccount(d, id = crypto.randomUUID()) {
  const ts = new Date().toISOString();
  d.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', ts, ts);
  return id;
}
function seedRelease(d, accountId, date = '2026-05-08T00:00:00Z', id = crypto.randomUUID()) {
  const ts = new Date().toISOString();
  d.prepare('INSERT INTO releases (id, account_id, title, release_date, canonical_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, accountId, 'September', date, `k-${id}`, ts, ts);
  return id;
}
function seedReading(d, accountId, day) {
  d.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers)
             VALUES (?, 'instagram', 'instagram', ?, ?, 100)`).run(accountId, day, `${day}T12:00:00.000Z`);
}

test('059 is additive and re-runnable: IF NOT EXISTS everywhere, no data step, no transaction control, touches no existing table', () => {
  const code = SQL_059.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.doesNotMatch(code, /\b(BEGIN|COMMIT|ROLLBACK)\b/);
  assert.doesNotMatch(code, /(^|;)\s*(INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE)\b/im, 'no data step and no change to an existing table');
  for (const m of code.matchAll(/CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+(?!IF\s+NOT\s+EXISTS)\w+/gi)) {
    assert.fail(`CREATE without IF NOT EXISTS: ${m[0]}`);
  }
  const d = db();
  // a forgotten ledger row re-runs the file: must be a no-op, never a throw
  d.exec(SQL_059);
  d.exec(SQL_059);
  const cols = d.prepare("SELECT name FROM pragma_table_info('release_windows')").all().map((r) => r.name);
  assert.deepEqual(cols.sort(), ['account_id', 'cleared_at', 'created_at', 'end_day', 'hashtag', 'id', 'payload_json', 'release_ref', 'release_title', 'source', 'start_day', 'updated_at'].sort());
  for (const t of ['release_windows', 'chart_hidden_spans']) {
    const fk = d.prepare(`SELECT * FROM pragma_foreign_key_list('${t}')`).all();
    assert.ok(fk.some((f) => f.table === 'accounts' && f.from === 'account_id' && f.on_delete === 'CASCADE'), `${t} → accounts CASCADE`);
    assert.ok(!fk.some((f) => f.table === 'releases'), `${t} has no FK to releases (survives a folded/re-imported release)`);
  }
});

test('the write model validates, upserts ONE live window per release, soft-clears, and never saves the suggestion', () => {
  const d = db();
  const a = seedAccount(d);
  const r = seedRelease(d, a);
  seedReading(d, a, '2026-04-19');
  assert.throws(() => rwW.validateReleaseWindowSet({ releaseRef: r, startDay: '2026-02-30', endDay: '2026-03-01' }), /real calendar day/);
  assert.throws(() => rwW.validateReleaseWindowSet({ releaseRef: r, startDay: '2026-05-10', endDay: '2026-05-01' }), /before the first day/);
  assert.throws(() => rwW.validateReleaseWindowSet({ releaseRef: r, startDay: '2025-01-01', endDay: '2026-05-01' }), /at most 366/);
  assert.throws(() => rwW.validateReleaseWindowSet({ releaseRef: r, startDay: '2026-05-08', endDay: '2026-06-04', hashtag: 'two tags' }), /one hashtag/);
  assert.throws(() => rwW.validateReleaseWindowSet({ releaseRef: r, startDay: '2026-05-08', endDay: '2026-06-04', sneaky: 1 }), /Unknown release window field/);
  assert.throws(() => rwW.validateReleaseWindowSet({ releaseRef: '../x', startDay: '2026-05-08', endDay: '2026-06-04' }), /Pick a release/);

  // GET before any SET: the suggestion is there, nothing is stored.
  const before = rwR.getReleaseWindow(a, r, { now: NOW });
  assert.equal(before.window, null);
  assert.deepEqual(before.suggestion, { startDay: '2026-05-08', endDay: '2026-06-04', days: 28, basis: 'first-28-days' });
  assert.equal(d.prepare('SELECT COUNT(*) n FROM release_windows').get().n, 0, 'reading a suggestion writes nothing');

  const v = rwW.validateReleaseWindowSet({ releaseRef: r, startDay: '2026-09-12', endDay: '2026-10-09', hashtag: 'September' });
  assert.equal(v.hashtag, '#September');
  const s1 = rwW.setReleaseWindow({ accountId: a, ...v });
  assert.equal(s1.created, true);
  const s2 = rwW.setReleaseWindow({ accountId: a, ...v, endDay: '2026-10-10' });
  assert.equal(s2.created, false);
  assert.equal(s2.id, s1.id, 'the live window is updated in place');
  assert.equal(d.prepare('SELECT COUNT(*) n FROM release_windows').get().n, 1);

  const running = rwR.getReleaseWindow(a, r, { now: NOW }).window;
  assert.equal(running.state, 'running');
  assert.equal(running.dayN, 14);
  assert.equal(running.days, 29);

  // another artist's release is refused
  const b = seedAccount(d);
  assert.match(rwW.setReleaseWindow({ accountId: b, ...v }).error, /not in this artist/);

  const c = rwW.clearReleaseWindow({ accountId: a, releaseRef: r });
  assert.equal(c.cleared, 1);
  assert.equal(rwR.getReleaseWindow(a, r, { now: NOW }).window, null);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM release_windows WHERE cleared_at IS NOT NULL').get().n, 1, 'soft clear keeps the row');
  assert.equal(rwW.clearReleaseWindow({ accountId: a, releaseRef: r }).cleared, 0, 'clearing twice is a no-op');
});

test('a window ends itself; a release before tracking gets no suggestion; a gone release keeps its title', () => {
  const d = db();
  const a = seedAccount(d);
  seedReading(d, a, '2024-01-01');
  const old = seedRelease(d, a, '2014-05-20T00:00:00Z');
  const g = rwR.getReleaseWindow(a, old, { now: NOW });
  assert.equal(g.beforeTracking, true);
  assert.equal(g.suggestion, null);
  assert.deepEqual(rwR.windowState({ startDay: '2026-02-27', endDay: '2026-03-26' }, '2026-09-25').state, 'ended');
  assert.equal(rwR.windowState({ startDay: '2026-10-01', endDay: '2026-10-28' }, '2026-09-25').startsInDays, 6);
  const r = seedRelease(d, a);
  rwW.setReleaseWindow({ accountId: a, releaseRef: r, startDay: '2026-05-08', endDay: '2026-06-04' });
  d.prepare('DELETE FROM releases WHERE id = ?').run(r);
  const list = rwR.listReleaseWindows(a, { now: NOW });
  assert.equal(list.windows.length, 1, 'no FK to releases: the window survives');
  assert.equal(list.windows[0].releaseFound, false);
  assert.equal(list.windows[0].titleWhenSet, 'September');
});

test('an artist row deleted with foreign keys ON cascades both new tables; a malformed payload_json never throws on read', () => {
  const d = db();
  const a = seedAccount(d);
  const r = seedRelease(d, a);
  rwW.setReleaseWindow({ accountId: a, releaseRef: r, startDay: '2026-05-08', endDay: '2026-06-04' });
  d.prepare("UPDATE release_windows SET payload_json = 'not json'").run();
  assert.equal(rwR.listReleaseWindows(a, { now: NOW }).windows.length, 1);
  d.prepare(`INSERT INTO chart_hidden_spans (id, account_id, platform_key, from_day, to_day, created_at, updated_at)
             VALUES (?, ?, 'facebook_2', '2025-04-11', '2026-04-20', 'x', 'x')`).run(crypto.randomUUID(), a);
  d.exec('PRAGMA foreign_keys = ON');
  d.prepare('DELETE FROM releases WHERE account_id = ?').run(a);
  d.prepare('DELETE FROM accounts WHERE id = ?').run(a);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM release_windows').get().n, 0);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM chart_hidden_spans').get().n, 0);
});

test('hidden spans: validated, one live hide per span, soft "Show again", never touches a reading', () => {
  const d = db();
  const a = seedAccount(d);
  seedReading(d, a, '2025-05-01');
  assert.throws(() => spans.validateHiddenSpanHide({ platformKey: 'Facebook 2', fromDay: '2025-04-11', toDay: '2026-04-20' }), /Invalid account/);
  assert.throws(() => spans.validateHiddenSpanHide({ platformKey: 'facebook_2', fromDay: '2026-04-20', toDay: '2025-04-11' }), /before the first/);
  assert.throws(() => spans.validateHiddenSpanHide({ platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', x: 1 }), /Unknown/);
  const before = d.prepare('SELECT COUNT(*) n FROM daily_snapshots').get().n;
  const h1 = spans.hideSpan({ accountId: a, platformKey: 'instagram', fromDay: '2025-04-11', toDay: '2026-04-20' });
  const h2 = spans.hideSpan({ accountId: a, platformKey: 'instagram', fromDay: '2025-04-11', toDay: '2026-04-20' });
  assert.equal(h2.id, h1.id);
  assert.equal(h2.created, false);
  assert.equal(spans.showSpan({ accountId: a, id: h1.id }).shown, 1);
  assert.equal(spans.showSpan({ accountId: a, id: h1.id }).shown, 0);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM daily_snapshots').get().n, before, 'no reading is deleted or added');
});

// copyClone(name) → the copy's path inside BASE (store audit L6, 2026-09-25).
// The profile can be a LIVE dev profile, so it is never opened in place: the
// database file and its -wal are copied and the copy is opened. The -shm is
// not copied on purpose — it is only the WAL's index, SQLite rebuilds it from
// the copied -wal on first open, and a copy taken a moment apart from the
// -wal could disagree with it.
function copyClone(name) {
  const copy = path.join(BASE, name);
  // FICLONE: a copy-on-write clone where the volume can (APFS), else a plain copy.
  fs.copyFileSync(CLONE, copy, fs.constants.COPYFILE_FICLONE);
  if (fs.existsSync(`${CLONE}-wal`)) fs.copyFileSync(`${CLONE}-wal`, `${copy}-wal`, fs.constants.COPYFILE_FICLONE);
  return copy;
}

test('REAL clone copy: 059 applies once on the real database and changes no existing row', { skip: !fs.existsSync(CLONE) && 'clone not present' }, () => {
  closeDatabase();
  const { DatabaseSync } = require('node:sqlite');
  const copy = copyClone('clone-copy.sqlite');
  // Counts from the COPY before the migration runner touches it.
  const src = new DatabaseSync(copy);
  const counts = {};
  try {
    for (const t of ['accounts', 'daily_snapshots', 'posts', 'releases', 'goals', 'journal_notes']) counts[t] = src.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  } finally { src.close(); }
  const d = freshDb(BASE, 'clone-copy.sqlite');
  assert.equal(d.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = '059_release_windows.sql'").get().n, 1);
  for (const [t, c] of Object.entries(counts)) assert.equal(d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, c, `${t} unchanged`);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM release_windows').get().n, 0, 'no campaign converted');
  assert.equal(d.prepare('SELECT COUNT(*) n FROM chart_hidden_spans').get().n, 0);
  const max = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
  const sept = d.prepare("SELECT id FROM releases WHERE account_id = ? AND title = 'September (feat. Ava Lindqvist)'").get(max).id;
  const g = rwR.getReleaseWindow(max, sept, { now: NOW });
  assert.deepEqual(g.suggestion, { startDay: '2026-05-08', endDay: '2026-06-04', days: 28, basis: 'first-28-days' });
  assert.equal(g.trackingBegan.day, '2024-01-01');
});
