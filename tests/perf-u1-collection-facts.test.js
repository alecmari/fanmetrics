'use strict';

// perf U1 (2026-10-01) — collection facts computed once per data change.
//
//   1 · readCollectionFacts is memoized per connection and Central day; the
//       memo is dropped by ANY write (this connection's total_changes, another
//       connection's commit via data_version, a schema change), never by a
//       timer, and is bypassed inside an open transaction (ROLLBACK safety).
//   2 · every collection read model and the weekly brief give identical output
//       with the memo on or off; nobody mutates memoized facts (deep-frozen
//       here).
//   3 · the weekly brief hands its status to the queue (one build per brief).
//   4 · status-service reuses the collector status until the next write/day.
//   5 · the menu bar's first refresh waits for the Mac to be idle (capped).
//
// Golden parity on the real data (the frozen clone fixture, copied into
// memory, read-only on disk) when it is on this machine.
//
// (A write-time sidecar table for raw_json was dropped from this unit: any
// trigger on raw_scrape_results is refused by the sync preflight,
// E_PREFLIGHT_DENYLIST_TRIGGER.)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'electron/v2/read-models/presentation/collection');
const cs = require(path.join(DIR, 'collector-status.js'));
const cq = require(path.join(DIR, 'capture-queue.js'));
const st = require(path.join(DIR, 'schedule-truth.js'));
const rl = require(path.join(DIR, 'run-ledger.js'));
const cm = require(path.join(DIR, 'coverage-map.js'));
const wb = require(path.join(ROOT, 'electron/v2/read-models/weekly-brief-read-model.js'));
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE } = require('./_clone-fixture.cjs');

const SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
  label TEXT, username TEXT, persona_id TEXT);
CREATE TABLE connection_freshness (account_id TEXT, platform_key TEXT, peer_id TEXT, base_platform TEXT,
  last_captured_synced_at TEXT, source_origin TEXT, capture_outcome TEXT DEFAULT 'ok', row_count INTEGER DEFAULT 0, last_run_id TEXT);
CREATE TABLE scrape_runs (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, run_type TEXT NOT NULL,
  status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER, error_message TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}', acknowledged_at TEXT, error_code TEXT, error_detail TEXT);
CREATE TABLE raw_scrape_results (id INTEGER PRIMARY KEY, run_id TEXT, account_id TEXT, platform_key TEXT,
  base_platform TEXT, raw_json TEXT NOT NULL, normalized_json TEXT, captured_at TEXT NOT NULL);
CREATE INDEX idx_raw_scrape_results_account_platform ON raw_scrape_results (account_id, platform_key, captured_at DESC);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers_source TEXT, recent_posts_sampled INTEGER, payload_json TEXT);
CREATE TABLE release_metric_points (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE stream_imports (id TEXT PRIMARY KEY, account_id TEXT, service TEXT, created_at TEXT, source_origin TEXT,
  row_count INTEGER DEFAULT 0, payload_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE audience_demographics (account_id TEXT, platform_key TEXT, captured_at TEXT, dimension TEXT);
CREATE TABLE audience_geo (account_id TEXT, platform_key TEXT, captured_at TEXT, scope TEXT);
CREATE TABLE release_geo (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE release_sources (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE posts (account_id TEXT, platform_key TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE health_events (id TEXT PRIMARY KEY, occurred_at TEXT, source TEXT, error_code TEXT, account_id TEXT,
  platform_key TEXT, message TEXT, detail_json TEXT DEFAULT '{}', acknowledged_at TEXT);
CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT, device_label TEXT);
CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, device_label TEXT);
CREATE TABLE pitch_submissions (account_id TEXT, platform_key TEXT, track_title TEXT, date_pitched TEXT, status TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT);
`;

const A = 'artist-a';
const B = 'artist-b';

function ins(db, table, row) {
  const keys = Object.keys(row);
  return db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...keys.map((k) => row[k]));
}

function meta(family, start, end, steps) {
  return { scraper_family: family, started_at: start, completed_at: end, steps };
}

// Two artists; raw rows cover the shapes the facts read meets: warnings as
// an array of objects, a scalar, an object, absent, empty; scrape_meta with and
// without steps; JSON5 text; several raw rows per run; captured_at ties; a
// row older than the facts window.
function seed(db) {
  ins(db, 'accounts', { id: A, name: 'Alpha' });
  ins(db, 'accounts', { id: B, name: 'Bravo' });
  for (const [acc, pk] of [[A, 'tiktok'], [A, 'instagram'], [B, 'youtube'], [B, 'tiktok']]) {
    ins(db, 'account_platforms', { account_id: acc, platform_key: pk, base_platform: pk, enabled: 1, label: pk, username: `${acc}-${pk}` });
  }
  let n = 0;
  const run = (acc, pk, day, status = 'success') => {
    n += 1;
    const id = `run-${n}`;
    ins(db, 'scrape_runs', {
      id, account_id: acc, platform_key: pk, base_platform: pk, run_type: 'scheduled', status,
      started_at: `${day}T14:00:00.000Z`, finished_at: `${day}T14:03:00.000Z`, duration_ms: 180000,
    });
    return id;
  };
  const raw = (runId, acc, pk, at, obj) => ins(db, 'raw_scrape_results', {
    run_id: runId, account_id: acc, platform_key: pk, base_platform: pk,
    raw_json: typeof obj === 'string' ? obj : JSON.stringify(obj), captured_at: at,
  });
  const days = ['2026-09-20', '2026-09-23', '2026-09-26', '2026-09-29', '2026-09-30'];
  for (const [i, day] of days.entries()) {
    const at = `${day}T14:02:00.000Z`;
    const r1 = run(A, 'tiktok', day, i === 2 ? 'partial' : 'success');
    raw(r1, A, 'tiktok', at, {
      followers_source_detail: i % 2 ? 'profile_header' : 'api',
      scrape_meta: meta('browser', `${day}T14:00:01.000Z`, `${day}T14:02:59.000Z`, [{ step: 'open', ms: 900 + i }, { step: 'read', ms: 2000 }]),
      warnings: i === 2 ? [{ code: 'posts_truncated', requested_posts: 50, collected_posts: 31, total_posts_reported: 80 }, { code: 'slow_page' }] : [],
    });
    // a second raw row for the same run at the same instant (tie → id order)
    raw(r1, A, 'tiktok', at, { scrape_meta: meta('browser-retry', null, null, null), warnings: i === 3 ? null : [] });
    const r2 = run(A, 'instagram', day);
    raw(r2, A, 'instagram', at, { scrape_meta: { scraper_family: 'api' }, warnings: [{ code: 'object_warning', requested_posts: 3 }] });
    const r3 = run(B, 'youtube', day, i === 4 ? 'failed' : 'success');
    raw(r3, B, 'youtube', at, i === 1 ? "{followers_source_detail: 'json5', warnings: [{code: 'j5',},],}" : { followers_source_detail: 'channel', warnings: [{ code: 'quota', requested_posts: null }] });
    ins(db, 'daily_snapshots', { account_id: A, platform_key: 'tiktok', snapshot_date: day, scraped_at: at, followers_source: 'profile', recent_posts_sampled: 12 });
    ins(db, 'daily_snapshots', { account_id: B, platform_key: 'youtube', snapshot_date: day, scraped_at: at, followers_source: 'api', recent_posts_sampled: 5 });
    ins(db, 'posts', { account_id: A, platform_key: 'tiktok', published_at: `${day}T10:00:00.000Z` });
  }
  // outside the 200-day window
  const old = run(A, 'tiktok', '2025-01-02');
  raw(old, A, 'tiktok', '2025-01-02T14:02:00.000Z', { warnings: [{ code: 'ancient' }], scrape_meta: meta('browser', null, null, []) });
  ins(db, 'health_events', { id: 'h1', occurred_at: '2026-09-26T14:05:00.000Z', source: 'drift-canary', error_code: 'layout', account_id: A, platform_key: 'tiktok', message: 'Page layout changed' });
  ins(db, 'stream_imports', { id: 'imp-1', account_id: B, service: 'spotify', created_at: '2026-09-28T09:00:00.000Z', source_origin: 'manual', row_count: 10, payload_json: '{}' });
}

function freshDb({ file = null } = {}) {
  const db = new DatabaseSync(file || ':memory:');
  db.exec(SCHEMA);
  seed(db);
  return db;
}

function withFlags(flags, fn) {
  const prev = cs._setFactsOptions(flags);
  try { return fn(); } finally { cs._setFactsOptions(prev); }
}

const NOW = '2026-10-01T15:00:00.000Z';
function allOutputs(db, accounts) {
  const out = {
    status: cs.loadCollectorStatus({ db, now: NOW }),
    queue: cq.loadCaptureQueue({ db, now: NOW }),
    schedule: st.loadScheduleTruth({ db, now: NOW, schedulerState: {} }),
    ledger: rl.loadRunLedger({ db, now: NOW, weeks: 26 }),
    coverage: cm.loadCoverageMap({ db, now: NOW, weeks: 26 }),
    statusDataset: cs.loadCollectorStatus({ db }),
  };
  for (const id of accounts || []) out[`brief:${id}`] = wb.loadWeeklyBrief(db, { accountId: id, now: NOW });
  return JSON.parse(JSON.stringify(out));
}

function factsPlain(db, id, now) {
  const f = cs.readCollectionFacts(db, id, { now });
  return JSON.parse(JSON.stringify({ ...f, peers: [...f.peers] }));
}

test('every collection read model: identical with the memo on or off', () => {
  const db = freshDb();
  const golden = withFlags({ memo: false }, () => allOutputs(db, null));
  const got = withFlags({ memo: true, freeze: true }, () => {
    allOutputs(db, null); // fill the memo
    return allOutputs(db, null); // served from it
  });
  assert.deepEqual(got, golden);
});

test('memo: a repeat read is the same object; any write drops it at once', () => {
  const db = freshDb();
  withFlags({ memo: true }, () => {
    const f1 = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    assert.equal(cs.readCollectionFacts(db, A, { now: '2026-10-01' }), f1, 'served from the memo');
    assert.notEqual(cs.readCollectionFacts(db, A, { now: '2026-09-30' }), f1, 'another day is another entry');
    // a new capture with a warning
    db.prepare(`INSERT INTO raw_scrape_results (run_id, account_id, platform_key, base_platform, raw_json, captured_at)
      VALUES ('run-1', ?, 'tiktok', 'tiktok', ?, '2026-10-01T09:00:00.000Z')`)
      .run(A, JSON.stringify({ warnings: [{ code: 'fresh_warning' }], scrape_meta: { scraper_family: 'api' } }));
    const f2 = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    assert.notEqual(f2, f1);
    assert.ok(f2.warnings.some((w) => w.code === 'fresh_warning'));
    assert.equal(f2.methods.length, f1.methods.length + 1);
    // a write to a table outside the fingerprint's MAX(rowid) list (total_changes)
    db.prepare('UPDATE account_platforms SET label = ? WHERE account_id = ? AND platform_key = ?').run('TikTok main', A, 'tiktok');
    const f3 = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    assert.notEqual(f3, f2);
    assert.equal(f3.platforms.find((p) => p.platform_key === 'tiktok').label, 'TikTok main');
    // an acknowledgement (UPDATE, no new rowid)
    db.prepare("UPDATE health_events SET acknowledged_at = '2026-10-01T10:00:00.000Z' WHERE id = 'h1'").run();
    const f4 = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    assert.equal(f4.healthEvents[0].acknowledged_at, '2026-10-01T10:00:00.000Z');
  });
});

test('memo: another connection\'s commit (sync apply, a second process) invalidates via data_version', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-u1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'facts.sqlite');
  const db = freshDb({ file });
  const other = new DatabaseSync(file);
  t.after(() => { try { other.close(); } catch (_) { /* */ } try { db.close(); } catch (_) { /* */ } });
  withFlags({ memo: true }, () => {
    const f1 = cs.readCollectionFacts(db, B, { now: '2026-10-01' });
    other.prepare(`INSERT INTO raw_scrape_results (run_id, account_id, platform_key, base_platform, raw_json, captured_at)
      VALUES ('run-x', ?, 'youtube', 'youtube', ?, '2026-10-01T08:00:00.000Z')`)
      .run(B, JSON.stringify({ warnings: [{ code: 'from_other_connection' }] }));
    const f2 = cs.readCollectionFacts(db, B, { now: '2026-10-01' });
    assert.notEqual(f2, f1);
    assert.ok(f2.warnings.some((w) => w.code === 'from_other_connection'), 'the other connection\'s insert fired the trigger');
    // an UPDATE elsewhere that changes no rowid
    other.prepare("UPDATE stream_imports SET row_count = 11 WHERE id = 'imp-1'").run();
    const f3 = cs.readCollectionFacts(db, B, { now: '2026-10-01' });
    assert.notEqual(f3, f2);
    assert.equal(f3.imports[0].row_count, 11);
  });
});

test('memo: bypassed inside an open transaction, so a ROLLBACK never leaves undone facts behind', () => {
  const db = freshDb();
  withFlags({ memo: true }, () => {
    const before = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    db.exec('BEGIN');
    db.prepare("UPDATE health_events SET acknowledged_at = '2026-10-01T10:00:00.000Z' WHERE id = 'h1'").run();
    const inside = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    assert.equal(inside.healthEvents[0].acknowledged_at, '2026-10-01T10:00:00.000Z');
    db.exec('ROLLBACK');
    const after = cs.readCollectionFacts(db, A, { now: '2026-10-01' });
    assert.equal(after.healthEvents[0].acknowledged_at, null);
    assert.deepEqual(JSON.parse(JSON.stringify(after.healthEvents)), JSON.parse(JSON.stringify(before.healthEvents)));
  });
});

test('memo is per connection: a swapped / restored database never sees the old file\'s facts', () => {
  const db1 = freshDb();
  const db2 = freshDb();
  db2.prepare('DELETE FROM raw_scrape_results WHERE account_id = ?').run(A);
  withFlags({ memo: true }, () => {
    const f1 = cs.readCollectionFacts(db1, A, { now: '2026-10-01' });
    const f2 = cs.readCollectionFacts(db2, A, { now: '2026-10-01' });
    assert.ok(f1.methods.length > 0);
    assert.equal(f2.methods.length, 0);
  });
});

test('weekly brief builds the collector status once and the queue reuses it', () => {
  const db = freshDb();
  const orig = cs.loadCollectorStatus;
  let calls = 0;
  cs.loadCollectorStatus = (...a) => { calls += 1; return orig(...a); };
  try {
    // This small schema has no post tables: the brief stops after its
    // status/queue step, which is the step counted here (the clone golden
    // test below runs whole briefs).
    try { wb.loadWeeklyBrief(db, { accountId: A, now: NOW }); } catch (_) { /* post tables absent */ }
  } finally {
    cs.loadCollectorStatus = orig;
  }
  assert.equal(calls, 1);
  // a queue without a handed-in status still builds its own
  const q1 = JSON.parse(JSON.stringify(cq.loadCaptureQueue({ db, accountId: A, now: NOW })));
  const flags = cs.misfiledPitchFlags(db, { now: '2026-10-01', accountId: A });
  const status = cs.loadCollectorStatus({ db, accountId: A, now: NOW, flags });
  const q2 = JSON.parse(JSON.stringify(cq.loadCaptureQueue({ db, accountId: A, now: NOW, flags, status })));
  assert.deepEqual(q2, q1);
});

test('status-service reuses the collector status until the next write or day', () => {
  const { collectorStatusMemo } = require(path.join(ROOT, 'electron/status-service.js'));
  const db = freshDb();
  withFlags({ memo: true }, () => {
    const s1 = collectorStatusMemo(db, NOW, { autoScrapeEnabled: true });
    assert.equal(collectorStatusMemo(db, '2026-10-01T15:30:00.000Z', { autoScrapeEnabled: true }), s1, 'same day, same settings');
    assert.notEqual(collectorStatusMemo(db, NOW, { autoScrapeEnabled: false }), s1, 'settings are part of the key');
    const again = collectorStatusMemo(db, NOW, { autoScrapeEnabled: true });
    db.prepare("UPDATE scrape_runs SET status = 'failed' WHERE id = 'run-1'").run();
    const after = collectorStatusMemo(db, NOW, { autoScrapeEnabled: true });
    assert.notEqual(after, again);
    const plain = withFlags({ memo: false }, () => cs.loadCollectorStatus({ db, now: NOW, accountId: null, settings: { autoScrapeEnabled: true } }));
    assert.deepEqual(JSON.parse(JSON.stringify(after)), JSON.parse(JSON.stringify(plain)));
  });
});

test('menu bar first refresh waits for idle input, capped', async () => {
  const mb = require(path.join(ROOT, 'electron/menubar/index.js'));
  const queue = [];
  const timers = {
    setTimeout: (fn, ms) => { const h = { fn, ms }; queue.push(h); return h; },
    clearTimeout: (h) => { const i = queue.indexOf(h); if (i >= 0) queue.splice(i, 1); },
    setInterval: () => ({}), clearInterval: () => {},
  };
  let idleSec = 0;
  let listed = 0;
  const bar = mb.createMenuBar({
    electron: { powerMonitor: { getSystemIdleTime: () => idleSec }, app: {} },
    timers,
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'perf-u1-mb-')),
    loadSettings: () => ({ menuBarEnabled: false, statusNotifyEnabled: false }),
    readers: { listArtists: () => { listed += 1; return []; }, signature: () => 'sig', loadFindings: () => [] },
    log: { info() {}, warn() {} },
  });
  bar.start();
  const runNext = () => { const h = queue.shift(); h.fn(); return h.ms; };
  assert.equal(runNext(), mb.FIRST_REFRESH_DELAY_MS);
  assert.equal(listed, 0, 'busy: deferred');
  assert.equal(queue[0].ms, mb.FIRST_IDLE_RETRY_MS);
  idleSec = 5;
  runNext();
  await new Promise((r) => setImmediate(r));
  assert.equal(listed, 1, 'idle: ran');
  // always busy → runs at the cap
  idleSec = 0;
  listed = 0;
  bar.stop();
  queue.length = 0;
  bar.start();
  runNext();
  let hops = 0;
  while (listed === 0 && queue.length && hops < 1000) { runNext(); hops += 1; await new Promise((r) => setImmediate(r)); }
  assert.equal(listed, 1);
  assert.equal(hops, Math.ceil(mb.FIRST_IDLE_CAP_MS / mb.FIRST_IDLE_RETRY_MS));
  bar.stop();
});

// ── golden parity on the real data (frozen clone fixture, copied into memory) ──

function memoryCopy(file) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(`ATTACH DATABASE '${file.replace(/'/g, "''")}' AS src`);
  const objs = db.prepare(`SELECT type, name, tbl_name, sql FROM src.sqlite_master
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`).all();
  for (const o of objs.filter((x) => x.type === 'table')) {
    if (/^CREATE VIRTUAL/i.test(o.sql)) continue;
    db.exec(o.sql);
    db.exec(`INSERT INTO main."${o.name}" SELECT * FROM src."${o.name}"`);
  }
  for (const o of objs.filter((x) => x.type === 'index')) { try { db.exec(o.sql); } catch (_) { /* */ } }
  for (const o of objs.filter((x) => x.type === 'view')) { try { db.exec(o.sql); } catch (_) { /* */ } }
  db.exec('DETACH DATABASE src');
  return db;
}

test('golden: clone fixture — status, queue, schedule, ledger, coverage, weekly briefs identical, memo on vs off', {
  skip: HAVE_CLONE_FIXTURE ? false : 'the clone fixture is not on this machine',
  timeout: 300000,
}, () => {
  const db = memoryCopy(CLONE_FIXTURE);
  const accounts = db.prepare('SELECT id FROM accounts WHERE archived_at IS NULL ORDER BY name').all().map((r) => r.id);
  const golden = withFlags({ memo: false }, () => allOutputs(db, accounts));
  const fast = withFlags({ memo: true, freeze: true }, () => { allOutputs(db, accounts); return allOutputs(db, accounts); });
  assert.deepEqual(fast, golden);
});
