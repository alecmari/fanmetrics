'use strict';

// 1.6 B5 Tools hardening (adversarial verifier, 2026-09-30). Runs on TEMP
// COPIES of the frozen clone fixture (VACUUM INTO; the fixture is opened
// read-only). Each test here failed on the pre-fix code:
//   1. Undo after later captures refuses ('changed-since', names the backup).
//   2. pre-fix backups have their own keep rule; the generic cap never evicts them.
//   3. A crash between the DB commit and the accounts.json write is finished
//      at boot from the intent marker; the next capture does not collide.
//   4. Merge tolerates capture-time differences; real conflicts are named,
//      with "Keep <B>'s readings for those days".
//   5. Sheets + Trends hub read corrections through the seam.
//   6. Reader Macs refuse the owner-data tools (E_READER_READ_ONLY).
//   7. Merge / move execute require the preview's planKey.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b5-hard-'));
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
const tools = require('../electron/v2/write-models/artist-merge');
const store = require('../electron/store/accounts-store');
const bk = require('../electron/v2/db/backup');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DUP = '99999999-9999-4999-8999-999999999999';
const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;

let _n = 0;
let _dir = null;
function freshClone() {
  closeDatabase();
  // Keep at most one clone (plus the backups/ dir inside it) on disk at a time.
  if (_dir) { try { fs.rmSync(_dir, { recursive: true, force: true }); } catch (_) {} }
  _n++;
  _dir = path.join(TEST_BASE, `clone-${_n}`);
  const dest = path.join(_dir, 'fanmetrics.sqlite');
  fs.mkdirSync(_dir, { recursive: true });
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  const db = bootstrap(dest);
  const accounts = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY id').all().map((a) => {
    const platforms = {};
    for (const p of db.prepare('SELECT platform_key, config_json FROM account_platforms WHERE account_id = ? ORDER BY platform_key').all(a.id)) {
      let cfg = {};
      try { cfg = JSON.parse(p.config_json || '{}') || {}; } catch (_) { cfg = {}; }
      platforms[p.platform_key] = cfg;
    }
    return { id: a.id, name: a.name, platforms };
  });
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts, revision: 1 }, null, 2));
  fs.rmSync(path.join(TEST_BASE, 'tombstones.json'), { force: true });
  fs.rmSync(path.join(TEST_BASE, tools.INTENT_FILE || 'artist-tool-intent.json'), { force: true });
  return { db, dest };
}
const rosterNow = () => JSON.parse(fs.readFileSync(path.join(TEST_BASE, 'accounts.json'), 'utf8')).accounts;

// A later capture: copy one row with a new day / capture time.
function cloneRow(db, t, where, binds, patch) {
  const r = db.prepare(`SELECT * FROM "${t}" WHERE ${where} LIMIT 1`).get(...binds);
  const cols = db.prepare(`PRAGMA table_info("${t}")`).all().filter((c) => !(c.pk && /INT/i.test(c.type))).map((c) => c.name);
  const o = { ...r, ...patch };
  if ('id' in o && typeof r.id === 'string') o.id = crypto.randomUUID();
  db.prepare(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => o[c] ?? null));
}

async function addDup() {
  const k = rosterNow().find((a) => a.id === DELIA);
  await store.addAccount({ id: DUP, name: 'Delia Marsh (2)', platforms: { instagram: { ...k.platforms.instagram } } });
}

// ── 1. undo after new data ──────────────────────────────────────────────────

test('undo refuses after new data arrived on the merged platforms (merge)', { skip }, async () => {
  const { db } = freshClone();
  await addDup();
  const pv = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  const res = await tools.mergeArtists({ fromId: DELIA, toId: DUP, planKey: pv.planKey });
  assert.equal(res.ok, true, JSON.stringify(res));
  const post = db.prepare("SELECT id FROM posts WHERE account_id = ? AND platform_key = 'facebook' LIMIT 1").get(DUP).id;
  cloneRow(db, 'post_metric_points', 'post_id = ?', [post], { captured_at: '2026-12-01T00:00:00Z' });
  cloneRow(db, 'daily_snapshots', "account_id = ? AND platform_key = 'facebook'", [DUP], { snapshot_date: '2026-12-01' });
  const fbBefore = db.prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook'").get(DUP).n;

  const u = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(u.ok, false);
  assert.equal(u.code, 'changed-since');
  assert.match(u.error, /^New data arrived since the merge\. Restore the backup from \d{1,2} \w{3} \d{4} at \d\d:\d\d instead, or keep the merge\.$/);
  assert.ok(u.newDataIn.includes('daily_snapshots'));
  // Nothing moved back; no point now belongs to a different artist than its post.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook'").get(DUP).n, fbBefore);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_metric_points m JOIN posts p ON p.id = m.post_id WHERE m.account_id <> p.account_id').get().n, 0);
  assert.ok(!rosterNow().some((a) => a.id === DELIA), 'merge kept');

  // The backup is gone → the message says so plainly instead of naming it.
  fs.rmSync(res.backupPath, { force: true });
  const u2 = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(u2.code, 'changed-since');
  assert.match(u2.error, /no longer on this Mac/);
  assert.doesNotMatch(u2.error, /Restore the backup from/);
});

test('undo refuses after new data arrived on the moved account (move); a clean undo still works', { skip }, async () => {
  const { db } = freshClone();
  const pv = tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'instagram' });
  const r = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'instagram', planKey: pv.planKey });
  assert.equal(r.ok, true, JSON.stringify(r));
  const p3 = db.prepare("SELECT id FROM posts WHERE account_id = ? AND platform_key = 'instagram_2' LIMIT 1").get(DELIA).id;
  cloneRow(db, 'post_metric_points', 'post_id = ?', [p3], { captured_at: '2026-12-01T00:00:00Z' });
  const u = await tools.undoArtistTool({ undoToken: r.undoToken });
  assert.equal(u.code, 'changed-since');
  assert.match(u.error, /^New data arrived since the move\. Restore the backup from .+ instead, or keep the move\.$/);
  assert.ok(rosterNow().find((a) => a.id === DELIA).platforms.instagram_2, 'move kept');

  // Without later data, undo is unchanged.
  freshClone();
  const pv2 = tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok' });
  const r2 = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok', planKey: pv2.planKey });
  assert.equal((await tools.undoArtistTool({ undoToken: r2.undoToken })).ok, true);
});

// ── 2. pre-fix backups ──────────────────────────────────────────────────────

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

test('pre-fix backups: never evicted by the generic cap; keep 30 or 90 days, whichever keeps more', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-prefix-'));
  const now = Date.now();
  const day = 86400000;
  // 40 old pre-fix copies (100..139 days ago), 5 young (1..5 days ago), 12 manual.
  const old = [];
  for (let i = 0; i < 40; i++) { const f = `${stamp(new Date(now - (100 + i) * day))}-pre-fix.sqlite`; old.push(f); fs.writeFileSync(path.join(dir, f), 'x'); }
  for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(dir, `${stamp(new Date(now - i * day))}-pre-fix.sqlite`), 'x');
  for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(dir, `${stamp(new Date(now - i * 3600000))}-manual.sqlite`), 'x');
  fs.writeFileSync(path.join(dir, `${stamp(new Date(now - 200 * day))}-pre-restore.sqlite`), 'x');

  bk._pruneBackups(dir);
  const after = fs.readdirSync(dir);
  assert.equal(after.filter((f) => f.includes('-pre-fix')).length, 45, 'generic cap leaves every pre-fix copy');
  assert.equal(after.filter((f) => f.includes('-manual')).length, 10);
  assert.equal(after.filter((f) => f.includes('-pre-restore')).length, 1);

  // Keep rule: 5 young + the newest 25 old = 30; an old one a journal names stays too.
  const referenced = old[39]; // the oldest
  const fake = { prepare: (sql) => ({
    get: () => (/sqlite_master/.test(sql) ? { 1: 1 } : null),
    all: () => [{ v: `/somewhere/${referenced}` }],
  }) };
  const out = bk.applyPreFixRetention(dir, { db: fake, nowMs: now });
  const left = fs.readdirSync(dir).filter((f) => f.includes('-pre-fix'));
  assert.equal(left.length, 31, JSON.stringify(out));
  assert.ok(left.includes(referenced), 'a backup an un-undone journal entry names is never pruned');
  assert.equal(bk.MIN_PRE_FIX_BACKUPS, 30);
  assert.equal(bk.PRE_FIX_KEEP_DAYS, 90);

  // 35 young copies: all kept (90 days keeps more than 30).
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-prefix2-'));
  for (let i = 1; i <= 35; i++) fs.writeFileSync(path.join(dir2, `${stamp(new Date(now - i * day))}-pre-fix.sqlite`), 'x');
  bk.applyPreFixRetention(dir2, { db: null, nowMs: now });
  assert.equal(fs.readdirSync(dir2).length, 35);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
});

test('pre-fix backups: the first tool backup survives ten further fixes', { skip }, async () => {
  const { db } = freshClone();
  const pv = tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok' });
  const r = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok', planKey: pv.planKey });
  assert.equal(r.ok, true);
  // The eleven extra backups below only exercise the retention cap, so shrink the
  // live DB first (drop the raw scrape payloads, ~half the fixture) to keep this
  // test from writing eleven full-size copies. The move's own backup is already written.
  db.exec('DELETE FROM raw_scrape_results');
  db.exec('VACUUM');
  for (let i = 0; i < 11; i++) assert.equal((await bk.backupDatabase('pre-fix')).ok, true);
  assert.ok(fs.existsSync(r.backupPath), 'the backup the move journal names still exists');
  const dbRow = require('../electron/v2/db/helpers/db-safe').getDbSafe()
    .prepare("SELECT new_value FROM data_change_log WHERE row_id = '@backup' AND change = ?").get(`tool_move:${r.undoToken}`);
  assert.equal(dbRow.new_value, r.backupPath);
});

// ── 3. crash between the DB commit and the accounts.json write ──────────────

test('crash after the DB commit: the boot recovery rolls accounts.json forward; the next capture does not collide', { skip }, async () => {
  const { db } = freshClone();
  const realW = store.withAccountsWrite;
  // The process "dies" at the accounts.json write: every later accounts write
  // attempt in that process fails too (so the in-process retry cannot finish it).
  let calls = 0;
  store.withAccountsWrite = (fn) => (calls++ === 0
    ? realW(({ read }) => fn({ read, write: () => { throw new Error('SIMULATED CRASH'); } }))
    : Promise.reject(new Error('SIMULATED CRASH (dead process)')));
  let r;
  try { r = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'soundcloud', planKey: tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'soundcloud' }).planKey }); } finally { store.withAccountsWrite = realW; }
  assert.equal(r.ok, false);
  assert.equal(r.code, 'accounts-write-pending');
  const marker = path.join(TEST_BASE, tools.INTENT_FILE);
  assert.ok(fs.existsSync(marker), 'intent marker left for the boot recovery');
  assert.ok(Object.hasOwn(rosterNow().find((a) => a.id === MAX).platforms, 'soundcloud'), 'json not yet updated');

  const rec = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec.ok, true);
  assert.equal(rec.outcome, 'rolled-forward');
  assert.ok(!fs.existsSync(marker), 'marker cleared');
  assert.ok(!Object.hasOwn(rosterNow().find((a) => a.id === MAX).platforms, 'soundcloud'));
  assert.ok(Object.hasOwn(rosterNow().find((a) => a.id === DELIA).platforms, 'soundcloud'));
  // accounts.json re-mirrored: SQLite agrees.
  assert.deepEqual(db.prepare("SELECT account_id FROM account_platforms WHERE base_platform = 'soundcloud'").all().map((x) => x.account_id), [DELIA]);
  assert.ok(db.prepare("SELECT 1 FROM data_change_log WHERE row_id = '@recover' AND new_value = 'rolled-forward' AND old_value LIKE 'tool_move:%'").get(), 'logged');
  // The next capture of that account (now Delia's) upserts without a UNIQUE clash.
  const ex = db.prepare("SELECT external_post_id FROM posts WHERE account_id = ? AND platform_key = 'soundcloud' LIMIT 1").get(DELIA);
  const posts = require('../electron/v2/write-models/posts');
  assert.doesNotThrow(() => posts.upsertPost({ accountId: DELIA, platformKey: 'soundcloud', basePlatform: 'soundcloud', post: { id: ex.external_post_id, caption: 'x' }, indexedAt: new Date().toISOString() }));
  // Undo then works as normal.
  const hist = tools.listArtistToolHistory({ accountId: MAX }).rows[0];
  assert.equal((await tools.undoArtistTool({ undoToken: hist.undoToken })).ok, true);
  assert.ok(Object.hasOwn(rosterNow().find((a) => a.id === MAX).platforms, 'soundcloud'));

  // A marker for a change that never committed is just cleared (and logged).
  fs.writeFileSync(marker, JSON.stringify({ change: 'tool_move:0123456789abcdef', at: 'x' }));
  const rec2 = tools.recoverArtistToolIntentAtBoot();
  assert.equal(rec2.outcome, 'cleared-not-committed');
  assert.ok(!fs.existsSync(marker));
  assert.equal(tools.recoverArtistToolIntentAtBoot().outcome, 'none');
});

test('main.js runs the intent recovery right after the DB opens, before the scheduler', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const boot = src.indexOf("log.info('[main] SQLite foundation ready');");
  const hook = src.indexOf('\n    _recoverArtistToolIntentAtBoot();\n');
  assert.match(src, /function _recoverArtistToolIntentAtBoot\(\) \{\s*try \{\s*const rec = require\('\.\/v2\/write-models\/artist-merge'\)\.recoverArtistToolIntentAtBoot\(\);/);
  assert.ok(boot > 0 && hook > boot, 'hook after the DB bootstrap');
  assert.ok(hook < src.indexOf('void reconcileEditionSync();', boot), 'before edition sync');
  assert.ok(hook < src.indexOf('  startScheduler();', boot), 'before the scheduler');
});

// ── 4. merge tolerates capture-time differences ─────────────────────────────

test('merge: same readings captured at different times are a duplicate; differing readings are named', { skip }, async () => {
  const { db } = freshClone();
  await addDup();
  const r = db.prepare("SELECT * FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram' ORDER BY snapshot_date DESC LIMIT 1").get(DELIA);
  const cols = Object.keys(r).filter((c) => c !== 'id');
  const o = { ...r, account_id: DUP, scraped_at: '2099-01-01T00:00:59.000Z' };
  db.prepare(`INSERT INTO daily_snapshots (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => o[c] ?? null));
  const pv = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.dropped.daily_snapshots, 1);
  const res = await tools.mergeArtists({ fromId: DELIA, toId: DUP, planKey: pv.planKey });
  assert.equal(res.ok, true);
  const kept = db.prepare("SELECT scraped_at FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram' AND snapshot_date = ?").all(DUP, r.snapshot_date);
  assert.deepEqual(kept.map((x) => x.scraped_at), ['2099-01-01T00:00:59.000Z'], "the target's row is kept");
  assert.equal((await tools.undoArtistTool({ undoToken: res.undoToken })).ok, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND snapshot_date = ? AND platform_key = 'instagram'").get(DELIA, r.snapshot_date).n, 1, 'undo restores the dropped reading');

  // Truly different numbers on that day: refused, named, with the keep option.
  db.prepare("UPDATE daily_snapshots SET followers = followers + 7 WHERE account_id = ? AND platform_key = 'instagram' AND snapshot_date = ?").run(DUP, r.snapshot_date);
  const no = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  assert.equal(no.code, 'collision');
  assert.ok(no.error.includes(`instagram on ${String(r.snapshot_date).slice(0, 10)}`), no.error);
  assert.ok(no.error.includes('Keep Delia Marsh (2)’s readings for those days'), no.error);
  assert.equal(no.canKeepTarget, true);
  assert.deepEqual(no.conflicts.map((c) => c.platformKey), ['instagram']);
  const keep = tools.previewMergeArtists({ fromId: DELIA, toId: DUP, keepTarget: true });
  assert.equal(keep.ok, true);
  const run = await tools.mergeArtists({ fromId: DELIA, toId: DUP, planKey: keep.planKey, keepTarget: true });
  assert.equal(run.ok, true);
  assert.equal(db.prepare("SELECT followers FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram' AND snapshot_date = ?").get(DUP, r.snapshot_date).followers, r.followers + 7);
});

// ── 5. corrections in Sheets + Trends hub ───────────────────────────────────

test('Sheets audience export and Trends hub provenance read the corrected value', { skip }, async () => {
  const { db } = freshClone();
  const cell = db.prepare("SELECT account_id, platform_key, snapshot_date, followers FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram' AND followers IS NOT NULL ORDER BY snapshot_date DESC LIMIT 1").get(MAX);
  db.prepare("UPDATE daily_snapshots SET followers_source = 'rounded' WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?").run(MAX, 'instagram', cell.snapshot_date);
  const dt = require('../electron/v2/write-models/data-tools');
  const CORR = cell.followers + 1234;
  const c = await dt.correctNumber({ accountId: MAX, platformKey: 'instagram', metric: 'followers', subjectDate: cell.snapshot_date, correctedValue: CORR, reason: 'test' });
  assert.equal(c.ok, true, JSON.stringify(c));

  const sheets = require('../electron/sheets-sync');
  const series = sheets.__test._audienceSeries(db, MAX, '2999-12-31');
  const pt = series.find((x) => x.platformKey === 'instagram' && x.measure === 'followers').points.find((p) => p.date === String(cell.snapshot_date).slice(0, 10));
  assert.equal(pt.value, CORR, 'Sheets exports the corrected value');
  assert.equal(pt.source, 'manual');

  const hub = require('../electron/v2/read-models/trends-hub-read-model');
  const { SOURCE_RANK } = require('../electron/store/shared/analytics-entry');
  const ranks = hub._followerSourceRanks(db, MAX, null, null, null).get('instagram');
  assert.equal(ranks.byDate.get(String(cell.snapshot_date).slice(0, 10)), SOURCE_RANK.manual, 'a corrected cell is manual, not rounded');
});

// ── 6. reader guard + 7. planKey required ───────────────────────────────────

test('reader guard: E_READER_READ_ONLY only when the server says this Mac is a reader', () => {
  const { _ownerToolReaderRefusal } = require('../electron/ipc-handlers');
  const host = (role) => ({ status: () => ({ role }) });
  const solo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-role-')), 'edition-last-role.json');
  // No sync history: off / unknown / no host / a throwing host all allow.
  assert.equal(_ownerToolReaderRefusal(host('off'), solo), null);
  assert.equal(_ownerToolReaderRefusal(host(undefined), solo), null);
  assert.equal(_ownerToolReaderRefusal(null, solo), null, 'solo Mac (no sync host) allows');
  assert.equal(_ownerToolReaderRefusal({ status: () => { throw new Error('x'); } }, solo), null);
  assert.equal(_ownerToolReaderRefusal(host('writer'), solo), null);
  const r = _ownerToolReaderRefusal(host('reader'), solo);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_READER_READ_ONLY');
});

test('reader guard remembers the last server-confirmed role: an offline / booting reader stays read-only', () => {
  const { _ownerToolReaderRefusal } = require('../electron/ipc-handlers');
  const host = (role) => ({ status: () => ({ role }) });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-role2-')), 'edition-last-role.json');
  assert.equal(_ownerToolReaderRefusal(host('reader'), file).code, 'E_READER_READ_ONLY');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).role, 'reader', 'persisted');
  // Before the first server answer (role 'off'), with no host at all, or unknown.
  assert.equal(_ownerToolReaderRefusal(host('off'), file).code, 'E_READER_READ_ONLY');
  assert.equal(_ownerToolReaderRefusal(null, file).code, 'E_READER_READ_ONLY');
  assert.equal(_ownerToolReaderRefusal(host(undefined), file).code, 'E_READER_READ_ONLY');
  // The server promotes this Mac to writer: allowed, and remembered.
  assert.equal(_ownerToolReaderRefusal(host('writer'), file), null);
  assert.equal(_ownerToolReaderRefusal(host('off'), file), null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /function _broadcastEditionChanged\(\) \{\s*\/\/[^\n]*\n\s*try \{ if \(_editionHost\) _rememberConfirmedRole\(/, 'heartbeats persist the role');
});

test('IPC: every owner-data write tool is reader-guarded; merge/move execute require planKey', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const block = (ch) => {
    const i = src.indexOf(`ipcMain.handle(CHANNELS.V2.${ch},`);
    assert.ok(i > 0, ch);
    return src.slice(i, src.indexOf('ipcMain.handle(', i + 10));
  };
  for (const ch of ['FIXES_DELETE_RELEASES', 'FIXES_DELETE_PITCH_ROWS', 'FIXES_REASSIGN_PITCH_ROWS', 'FIXES_RESTORE_PITCH_ROWS',
    'TOOLS_CORRECT_NUMBER', 'TOOLS_UNDO_CORRECTION']) {
    assert.match(block(ch), /_ownerToolReaderRefusal\(\)/, ch);
  }
  for (const ch of ['TOOLS_MERGE_ARTISTS', 'TOOLS_MOVE_ACCOUNT']) {
    assert.match(block(ch), /write: true, requirePlanKey: true/, ch);
  }
  assert.match(block('TOOLS_UNDO_ARTIST_TOOL'), /write: true/);
  const th = src.slice(src.indexOf('const _toolHandler ='), src.indexOf('const _artistTools ='));
  assert.match(th, /if \(guard\) \{\s*const roRefusal = _ownerToolReaderRefusal\(\);/);
  assert.match(th, /if \(requirePlanKey && !clean\.planKey\) return \{ error: 'Invalid planKey' \};/);
});

// ── follow-up (verifier v2/v3) ──────────────────────────────────────────────

test('merge undo counts release-keyed rows: a for-Artists point on a moved release refuses undo', { skip }, async () => {
  const { db } = freshClone();
  await addDup();
  const pv = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  const res = await tools.mergeArtists({ fromId: DELIA, toId: DUP, planKey: pv.planKey });
  assert.equal(res.ok, true);
  const rel = db.prepare('SELECT id FROM releases WHERE account_id = ? LIMIT 1').get(DUP).id;
  cloneRow(db, 'release_metric_points', 'release_id = ?', [rel], { captured_at: '2026-12-01T00:00:00Z' });
  const u = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('release_metric_points'), JSON.stringify(u.newDataIn));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM release_metric_points m JOIN releases r ON r.id = m.release_id WHERE m.account_id <> r.account_id").get().n, 0);
});

test('move undo refuses after a moved reading was re-captured in place (same row count)', { skip }, async () => {
  const { db } = freshClone();
  const pv = tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok' });
  const r = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok', planKey: pv.planKey });
  const last = db.prepare('SELECT snapshot_date AS d FROM daily_snapshots WHERE account_id = ? AND platform_key = ? ORDER BY snapshot_date DESC LIMIT 1').get(DELIA, r.newPlatformKey).d;
  require('../electron/v2/write-models/snapshots').upsertDailySnapshot({ accountId: DELIA, platformKey: r.newPlatformKey, basePlatform: 'tiktok', snapshotDate: last, scrapedAt: '2099-01-01T00:00:00.000Z', snapshot: { followers: 999999 } });
  assert.equal((await tools.undoArtistTool({ undoToken: r.undoToken })).code, 'changed-since');
});

test('merge duplicate compare keeps payload_json (and every non-capture-time column)', { skip }, async () => {
  const { db } = freshClone();
  await addDup();
  const s = db.prepare("SELECT * FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram' ORDER BY snapshot_date DESC LIMIT 1").get(DELIA);
  const cols = Object.keys(s).filter((c) => c !== 'id');
  const o = { ...s, account_id: DUP, scraped_at: '2099-01-01T00:00:00.000Z', payload_json: JSON.stringify({ streams: { apple: 123456 } }) };
  db.prepare(`INSERT INTO daily_snapshots (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => o[c] ?? null));
  const pv = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  assert.equal(pv.ok, false, 'a differing payload is a different reading');
  assert.equal(pv.code, 'collision');
  assert.ok(pv.error.includes(`instagram on ${String(s.snapshot_date).slice(0, 10)}`), pv.error);
});

test('a pending intent is finished before ANY other accounts.json write (no row churn, no duplicate key)', { skip }, async () => {
  const { db } = freshClone();
  const realW = store.withAccountsWrite;
  let calls = 0;
  store.withAccountsWrite = (fn) => (calls++ === 0
    ? realW(({ read }) => fn({ read, write: () => { throw new Error('SIMULATED CRASH'); } }))
    : Promise.reject(new Error('SIMULATED CRASH (dead process)')));
  let r;
  try { r = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'soundcloud', planKey: tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'soundcloud' }).planKey }); } finally { store.withAccountsWrite = realW; }
  assert.equal(r.code, 'accounts-write-pending');
  const apBefore = db.prepare("SELECT id, account_id FROM account_platforms WHERE base_platform = 'soundcloud'").all();
  assert.deepEqual(apBefore.map((x) => x.account_id), [DELIA]);
  // Before any restart, an unrelated edit writes accounts.json.
  // Built from the stale file (Delia without soundcloud): refused, not written back.
  const k = store.loadAccounts().accounts.find((a) => a.id === DELIA);
  await assert.rejects(store.updateAccount({ ...k, name: 'stale' }), (e) => e.code === 'STALE_REVISION');
  assert.ok(!fs.existsSync(store.ARTIST_TOOL_INTENT_PATH), 'intent finished first');
  // Reloaded and retried: fine.
  const k2 = store.loadAccounts().accounts.find((a) => a.id === DELIA);
  await store.updateAccount({ ...k2, name: 'Delia Marsh (edited)' });
  assert.deepEqual(db.prepare("SELECT id, account_id FROM account_platforms WHERE base_platform = 'soundcloud'").all(), apBefore, 'same row, same artist');
  const roster = rosterNow();
  assert.ok(!Object.hasOwn(roster.find((a) => a.id === MAX).platforms, 'soundcloud'));
  assert.ok(Object.hasOwn(roster.find((a) => a.id === DELIA).platforms, 'soundcloud'));
  assert.equal(roster.find((a) => a.id === DELIA).name, 'Delia Marsh (edited)');
  const ex = db.prepare("SELECT external_post_id FROM posts WHERE account_id = ? AND platform_key = 'soundcloud' LIMIT 1").get(DELIA);
  assert.doesNotThrow(() => require('../electron/v2/write-models/posts').upsertPost({ accountId: DELIA, platformKey: 'soundcloud', basePlatform: 'soundcloud', post: { id: ex.external_post_id, caption: 'x' }, indexedAt: new Date().toISOString() }));
  const hist = tools.listArtistToolHistory({ accountId: MAX }).rows[0];
  assert.equal((await tools.undoArtistTool({ undoToken: hist.undoToken })).ok, true);
});

// ── follow-up 2 (verifier v4 + role reset) ──────────────────────────────────

test('merge undo counts a new comment on a moved post in a SHARED platform slot', { skip }, async () => {
  const { db } = freshClone();
  await addDup(); // DUP shares Delia's Instagram slot
  const pv = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  const res = await tools.mergeArtists({ fromId: DELIA, toId: DUP, planKey: pv.planKey });
  assert.equal(res.ok, true);
  const c = db.prepare("SELECT * FROM comments WHERE account_id = ? AND platform_key = 'instagram' LIMIT 1").get(DUP);
  assert.ok(c, 'fixture has instagram comments');
  const cols = db.prepare('PRAGMA table_info(comments)').all().filter((x) => !(x.pk && /INT/i.test(x.type))).map((x) => x.name);
  const o = { ...c, external_comment_id: `NEW-${Date.now()}` };
  if (typeof c.id === 'string') o.id = crypto.randomUUID();
  db.prepare(`INSERT INTO comments (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((x) => o[x] ?? null));
  const u = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(u.code, 'changed-since');
  assert.ok(u.newDataIn.includes('comments'), JSON.stringify(u.newDataIn));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.account_id <> p.account_id').get().n, 0);
});

test('the remembered reader role is forgotten on sign-out, leaving the org, and switching sync off', () => {
  const H = require('../electron/ipc-handlers');
  const host = (role) => ({ status: () => ({ role }) });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-role3-')), 'edition-last-role.json');
  const becomeReader = () => { H._ownerToolReaderRefusal(host('reader'), file); assert.equal(H._ownerToolReaderRefusal(host('off'), file).code, 'E_READER_READ_ONLY'); };

  becomeReader();
  assert.equal(H._onTeamStatusForRole({ authState: 'signed-in', identityState: 'active' }, file), false, 'a normal heartbeat keeps it');
  assert.equal(H._onTeamStatusForRole({ authState: 'signed-in', identityState: null }, file), false, 'not yet probed keeps it');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file).code, 'E_READER_READ_ONLY');
  assert.equal(H._onTeamStatusForRole({ authState: 'signed-out', identityState: null }, file), true, 'sign-out');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file), null);

  becomeReader();
  // fix16 sync-role (roles-welcome-r2-2): only explicit revocation evidence from
  // the server vocabulary forgets the role ('removed' is not a server state).
  assert.equal(H._onTeamStatusForRole({ authState: 'signed-in', identityState: 'membership_revoked' }, file), true, 'left / removed');
  assert.equal(H._ownerToolReaderRefusal(null, file), null);

  becomeReader();
  assert.equal(H._onSettingsPatchForRole({ theme: 'dusk' }, file), false);
  assert.equal(H._onSettingsPatchForRole({ editionSync: true }, file), false);
  assert.equal(H._onSettingsPatchForRole({ editionSync: false }, file), true, 'sync switched off');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file), null);

  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  assert.equal((src.match(/_onSettingsPatchForRole\(sanitized\);/g) || []).length, 2, 'both settings-patch paths');
  assert.match(src, /teamController\.onEvent\(\(evt\) => \{ if \(evt && evt\.type === 'status'\) _onTeamStatusForRole\(evt\.status\); \}\);/);
});
