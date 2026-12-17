'use strict';

// v2-health-read-model.test.js
//
// Tests for electron/v2/read-models/health-read-model.js (migration 013).
// Coverage plan:
//   1  DB unavailable → safe empty skeleton returned
//   2  attention grouping: 2 failed runs, same (platform, code) → 1 group
//   3  attention grouping: different codes → 2 groups
//   4  attention lastAt: correct max across runs in a group
//   5  attention: acknowledged runs excluded
//   6  attention: 7d window — runs older than 7d excluded from attention
//   7  attention: health_events included in attention groups
//   8  legacy NULL error_code: read-time classification via classifyError
//   9  attention: tech array capped at 5
//  10  counts.attention = groups length
//  11  counts.failed24h parity with loadActivity on same fixture (PARITY TEST)
//  12  counts.imports7d
//  13  counts.system7d
//  14  timeline filter='all': includes runs + imports + health_events
//  15  timeline filter='failures': only failed/cancelled runs + health_events
//  16  timeline filter='imports': only stream_imports
//  17  timeline filter='system': only health_events
//  18  timeline: limit applied after union sort
//  19  timeline: newest first
//  20  timeline sentence: success scrape
//  21  timeline sentence: failed scrape uses plainCause
//  22  timeline sentence: cancelled scrape
//  23  timeline sentence: import via capture
//  24  timeline sentence: import via API
//  25  timeline sentence: import CSV (default)
//  26  timeline sentence: system event uses message field
//  27  timeline: failed runs carry tech block; success runs do not
//  28  timeline: system events always carry tech block
//  29  accountId scoping: runs scoped; NULL-account health_events always included
//  30  accountId scoping: stream_imports scoped to account
//  31  lastCollection: max of run finished_at and import created_at
//  32  lastCollection: stream_import source_origin='passive' → via='capture'
//  33  lastCollection: stream_import source_origin='api' → via='api'
//  34  lastCollection: null when no runs or imports
//  35  sessions and connections are passthrough from live

const test  = require('node:test');
const assert = require('node:assert/strict');
const fs    = require('fs');
const os    = require('os');
const path  = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-health-rm-'));

// ── Bootstrap mocks ──────────────────────────────────────────────────────────

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { buildHealthVM, countFailedLast24h } = require('../electron/v2/read-models/health-read-model');
const { loadActivity }  = require('../electron/v2/read-models/activity-read-model');

// ── DB helpers ────────────────────────────────────────────────────────────────

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `hrm-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Fixture helpers ───────────────────────────────────────────────────────────

function uid()  { return `t_${crypto.randomUUID()}`; }
function now()  { return new Date().toISOString(); }
function ago(ms) { return new Date(Date.now() - ms).toISOString(); }

const D   = 24 * 60 * 60 * 1000;   // 1 day in ms
const H   = 60 * 60 * 1000;         // 1 hour in ms

function seedAccount(db, id = uid(), name = 'Test Artist') {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, name, ts, ts);
  return id;
}

function seedRun(db, overrides = {}) {
  const id = overrides.id || uid();
  const ts = now();
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status,
       started_at, finished_at, error_message, error_code, error_detail, acknowledged_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    id,
    overrides.account_id  || null,
    overrides.platform_key || 'tiktok',
    overrides.base_platform || 'tiktok',
    overrides.run_type    || 'dashboard',
    overrides.status      || 'failed',
    overrides.started_at  || ts,
    overrides.finished_at || ts,
    overrides.error_message || null,
    overrides.error_code    || null,
    overrides.error_detail  || null,
    overrides.acknowledged_at || null,
  );
  return id;
}

function seedHealthEvent(db, overrides = {}) {
  const id = overrides.id || uid();
  const ts = now();
  db.prepare(`
    INSERT INTO health_events
      (id, occurred_at, source, error_code, account_id, platform_key,
       message, detail_json, acknowledged_at)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(
    id,
    overrides.occurred_at || ts,
    overrides.source       || 'sessions',
    overrides.error_code   || 'E_SQLITE_MIRROR_FAILURE',
    overrides.account_id   || null,
    overrides.platform_key || null,
    overrides.message      || null,
    overrides.detail_json  || '{}',
    overrides.acknowledged_at || null,
  );
  return id;
}

function seedImport(db, overrides = {}) {
  const id = overrides.id || uid();
  db.prepare(`
    INSERT INTO stream_imports
      (id, account_id, service, row_count, source_origin, created_at)
    VALUES (?,?,?,?,?,?)
  `).run(
    id,
    overrides.account_id  || null,
    overrides.service     || 'spotify',
    overrides.row_count   || 10,
    overrides.source_origin || null,
    overrides.created_at  || now(),
  );
  return id;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

// 1. DB unavailable → safe empty skeleton
test('1: DB unavailable returns empty skeleton', () => {
  closeDatabase();
  const vm = buildHealthVM();
  assert.deepStrictEqual(vm.attention, []);
  assert.deepStrictEqual(vm.timeline, []);
  assert.deepStrictEqual(vm.counts, { attention: 0, failed24h: 0, imports7d: 0, system7d: 0 });
  assert.strictEqual(vm.sessions, null);
  assert.strictEqual(vm.connections, null);
  assert.strictEqual(vm.lastCollection, null);
  // re-establish for subsequent tests
  freshDb();
});

// 2. Two failed runs, same platform+code → 1 attention group
test('2: two failed runs same platform+code → 1 attention group', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const code = 'TIKTOK_AUTH_REQUIRED';
  seedRun(db, { account_id: acc, platform_key: 'tiktok', status: 'failed', error_code: code });
  seedRun(db, { account_id: acc, platform_key: 'tiktok', status: 'failed', error_code: code });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 1, 'should merge into 1 group');
  assert.strictEqual(vm.attention[0].count, 2);
  assert.strictEqual(vm.attention[0].code, code);
  assert.strictEqual(vm.attention[0].platformKey, 'tiktok');
  assert.strictEqual(vm.attention[0].source, 'scrape');
});

// 3. Different codes → 2 groups
test('3: different error_codes → 2 attention groups', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, platform_key: 'tiktok', status: 'failed', error_code: 'TIKTOK_AUTH_REQUIRED' });
  seedRun(db, { account_id: acc, platform_key: 'tiktok', status: 'failed', error_code: 'TIKTOK_THROTTLED_OR_CHALLENGED' });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 2);
  const codes = vm.attention.map(g => g.code).sort();
  assert.deepStrictEqual(codes, ['TIKTOK_AUTH_REQUIRED', 'TIKTOK_THROTTLED_OR_CHALLENGED'].sort());
});

// 4. attention lastAt is the most recent run's started_at within the group
test('4: attention lastAt is max started_at within group', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const older = ago(5 * H);
  const newer = ago(1 * H);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: older, finished_at: older });
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: newer, finished_at: newer });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 1);
  assert.strictEqual(vm.attention[0].lastAt, newer);
  // firstAt spans the group (oldest occurrence) — the UI uses it to label
  // multi-day recurring issues ("5 failed runs since Jun 8").
  assert.strictEqual(vm.attention[0].firstAt, older);
});

// 5. Acknowledged runs excluded from attention
test('5: acknowledged runs excluded from attention', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // failed + acknowledged → excluded
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', acknowledged_at: ago(H) });
  // failed + not acknowledged → included
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED' });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 1, 'only unacknowledged group should appear');
  assert.strictEqual(vm.attention[0].count, 1);
});

// 6. Runs older than 7d excluded from attention but appear in timeline
test('6: runs older than 7d excluded from attention', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const oldTs = ago(8 * D);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_SCRAPE_TIMEOUT', started_at: oldTs, finished_at: oldTs });

  const vm = buildHealthVM({ accountId: acc, filter: 'all' });
  assert.strictEqual(vm.attention.length, 0, 'old run should not appear in attention');
  // should appear in 'all' timeline (no time filter on timeline)
  assert.ok(vm.timeline.length > 0, 'old run should still appear in timeline');
});

// 7. health_events included in attention groups
test('7: health_events contribute to attention groups', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedHealthEvent(db, { error_code: 'E_SQLITE_MIRROR_FAILURE', occurred_at: ago(H) });

  const vm = buildHealthVM({ accountId: acc });
  const sysGroup = vm.attention.find(g => g.source === 'system');
  assert.ok(sysGroup, 'system event should create an attention group');
  assert.strictEqual(sysGroup.code, 'E_SQLITE_MIRROR_FAILURE');
});

// 8. Legacy NULL error_code: classified from error_message at read time
test('8: NULL error_code classified from error_message at read time', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // Classic "session expired" message, no error_code stored
  seedRun(db, {
    account_id: acc,
    platform_key: 'instagram',
    status: 'failed',
    error_code: null,
    error_message: 'session expired',
  });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 1);
  // classifyError('session expired', { platformKey: 'instagram' }) → 'INSTAGRAM_AUTH_REQUIRED'
  assert.strictEqual(vm.attention[0].code, 'INSTAGRAM_AUTH_REQUIRED');
});

// 8b. HLTH-3: a stored E_UNKNOWN row whose message now matches the WIDENED
// classifier (fix 5: "Session may be invalid" family) re-derives at read
// time to the real code — _resolveRow treats a stored E_UNKNOWN as
// non-authoritative and re-classifies from error_message on every read, so
// this widening auto-fixes existing stored rows with no backfill needed.
test('8b: stored E_UNKNOWN row re-derives via the widened "session may be invalid" classifier', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, {
    account_id: acc,
    platform_key: 'instagram',
    status: 'failed',
    error_code: 'E_UNKNOWN', // as if written before the classifier was widened
    error_message: 'Instagram: could not extract profile data for @x. Session may be invalid.',
  });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 1);
  assert.strictEqual(vm.attention[0].code, 'INSTAGRAM_AUTH_REQUIRED');
});

// 9. tech array capped at 5 most recent
test('9: attention tech array capped at 5', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  for (let i = 0; i < 8; i++) {
    const ts = ago((8 - i) * H);  // oldest first, newest last
    seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: ts, finished_at: ts });
  }

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.attention.length, 1);
  assert.strictEqual(vm.attention[0].count, 8);
  assert.strictEqual(vm.attention[0].tech.length, 5, 'tech capped at 5');
});

// 10. counts.attention equals groups length
test('10: counts.attention equals attention groups length', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'TIKTOK_AUTH_REQUIRED' });
  seedRun(db, { account_id: acc, platform_key: 'instagram', status: 'failed', error_code: 'INSTAGRAM_AUTH_REQUIRED' });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.counts.attention, vm.attention.length);
  assert.strictEqual(vm.counts.attention, 2);
});

// 11. counts.failed24h PARITY with loadActivity on same fixture
test('11: counts.failed24h parity with loadActivity on same fixture', () => {
  const db = freshDb();
  const acc = seedAccount(db);

  // 2 unacknowledged failed within 24h
  const recent1 = ago(1 * H);
  const recent2 = ago(2 * H);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: recent1, finished_at: recent1 });
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_SCRAPE_TIMEOUT', started_at: recent2, finished_at: recent2 });
  // 1 acknowledged failed within 24h → excluded from both
  const recent3 = ago(3 * H);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: recent3, finished_at: recent3, acknowledged_at: ago(30 * 60 * 1000) });
  // 1 failed older than 24h → excluded from both
  const old1 = ago(25 * H);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: old1, finished_at: old1 });

  const healthVm   = buildHealthVM({ accountId: acc });
  const activityVm = loadActivity({ accountId: acc });

  assert.strictEqual(
    healthVm.counts.failed24h,
    activityVm.failedLast24h,
    'health.counts.failed24h must equal loadActivity.failedLast24h on same fixture',
  );
  assert.strictEqual(healthVm.counts.failed24h, 2, 'should be exactly 2');
});

// 12. counts.imports7d
test('12: counts.imports7d counts stream_imports in last 7d', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, created_at: ago(1 * D) });
  seedImport(db, { account_id: acc, created_at: ago(3 * D) });
  seedImport(db, { account_id: acc, created_at: ago(8 * D) }); // older than 7d

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.counts.imports7d, 2);
});

// 13. counts.system7d
test('13: counts.system7d counts health_events in last 7d', () => {
  const db = freshDb();
  seedHealthEvent(db, { occurred_at: ago(1 * D) });
  seedHealthEvent(db, { occurred_at: ago(6 * D) });
  seedHealthEvent(db, { occurred_at: ago(8 * D) }); // older than 7d

  const vm = buildHealthVM();
  assert.strictEqual(vm.counts.system7d, 2);
});

// 14. timeline filter='all' includes runs + imports + health_events
test("14: timeline filter='all' includes all three sources", () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, status: 'success', error_code: null });
  seedImport(db, { account_id: acc });
  seedHealthEvent(db, { account_id: acc });

  const vm = buildHealthVM({ accountId: acc, filter: 'all' });
  const kinds = new Set(vm.timeline.map(e => e.kind));
  assert.ok(kinds.has('scrape'), 'all filter: scrape entries present');
  assert.ok(kinds.has('import'), 'all filter: import entries present');
  assert.ok(kinds.has('system'), 'all filter: system entries present');
});

// 15. timeline filter='failures' only failed/cancelled runs + all health_events
test("15: timeline filter='failures' includes failed/cancelled runs and all health_events", () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED' });
  seedRun(db, { account_id: acc, status: 'cancelled', error_code: null });
  seedRun(db, { account_id: acc, status: 'success', error_code: null });
  seedImport(db, { account_id: acc });
  seedHealthEvent(db);

  const vm = buildHealthVM({ accountId: acc, filter: 'failures' });
  const kinds = vm.timeline.map(e => e.kind);
  assert.ok(kinds.includes('scrape'), 'failures filter: failed/cancelled scrape runs present');
  assert.ok(kinds.includes('system'), 'failures filter: health_events present');
  assert.ok(!kinds.includes('import'), 'failures filter: imports excluded');

  const scrapeEntries = vm.timeline.filter(e => e.kind === 'scrape');
  const statuses = scrapeEntries.map(e => e.status);
  assert.ok(!statuses.includes('success'), 'success runs excluded in failures filter');
});

// 16. timeline filter='imports' only stream_imports
test("16: timeline filter='imports' only stream_imports", () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED' });
  seedImport(db, { account_id: acc });
  seedHealthEvent(db);

  const vm = buildHealthVM({ accountId: acc, filter: 'imports' });
  assert.ok(vm.timeline.every(e => e.kind === 'import'), 'only imports in timeline');
  assert.strictEqual(vm.timeline.length, 1);
});

// 17. timeline filter='system' only health_events
test("17: timeline filter='system' only health_events", () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED' });
  seedImport(db, { account_id: acc });
  seedHealthEvent(db);

  const vm = buildHealthVM({ accountId: acc, filter: 'system' });
  assert.ok(vm.timeline.every(e => e.kind === 'system'), 'only system events in timeline');
  assert.strictEqual(vm.timeline.length, 1);
});

// 18. limit applied after union sort
test('18: limit applied after union sort', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  for (let i = 0; i < 10; i++) {
    seedRun(db, { account_id: acc, status: 'success', started_at: ago(i * H), finished_at: ago(i * H) });
  }
  const vm = buildHealthVM({ accountId: acc, filter: 'all', limit: 3 });
  assert.strictEqual(vm.timeline.length, 3);
});

// 19. timeline newest first
test('19: timeline sorted newest first', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const t1 = ago(3 * H);
  const t2 = ago(1 * H);
  const t3 = ago(2 * H);
  seedRun(db, { account_id: acc, status: 'success', started_at: t1, finished_at: t1 });
  seedRun(db, { account_id: acc, status: 'success', started_at: t2, finished_at: t2 });
  seedRun(db, { account_id: acc, status: 'success', started_at: t3, finished_at: t3 });

  const vm = buildHealthVM({ accountId: acc, filter: 'all', limit: 10 });
  const ats = vm.timeline.map(e => e.at);
  for (let i = 1; i < ats.length; i++) {
    assert.ok(ats[i] <= ats[i - 1], `entry[${i}] should not be newer than entry[${i - 1}]`);
  }
});

// 20. timeline sentence: success scrape
test('20: timeline sentence: success scrape contains platform + runType + "completed"', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, platform_key: 'spotify', status: 'success', run_type: 'dashboard' });

  const vm = buildHealthVM({ accountId: acc, filter: 'all', limit: 10 });
  const entry = vm.timeline.find(e => e.kind === 'scrape' && e.status === 'success');
  assert.ok(entry, 'success entry found');
  assert.match(entry.sentence, /completed/i, 'sentence contains "completed"');
  assert.match(entry.sentence, /Spotify/i, 'sentence contains platform label');
});

// 21. timeline sentence: failed scrape uses plainCause
test('21: timeline sentence: failed scrape uses taxonomy plainCause', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, {
    account_id: acc,
    platform_key: 'tiktok',
    status: 'failed',
    error_code: 'TIKTOK_AUTH_REQUIRED',
  });

  const vm = buildHealthVM({ accountId: acc, filter: 'all' });
  const entry = vm.timeline.find(e => e.kind === 'scrape' && e.status === 'failed');
  assert.ok(entry, 'failed entry found');
  // TIKTOK_AUTH_REQUIRED plainCause = 'TikTok OAuth token expired'
  assert.match(entry.sentence, /TikTok.*OAuth.*expired/i);
});

// 22. timeline sentence: cancelled scrape
test('22: timeline sentence: cancelled scrape', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, platform_key: 'youtube', status: 'cancelled', error_code: 'CANCELLED' });

  const vm = buildHealthVM({ accountId: acc, filter: 'all' });
  const entry = vm.timeline.find(e => e.status === 'cancelled');
  assert.ok(entry, 'cancelled entry found');
  assert.match(entry.sentence, /cancelled/i);
});

// 23. timeline sentence: import via capture (source_origin='passive')
test('23: timeline sentence: import via capture when source_origin=passive', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'spotify', row_count: 42, source_origin: 'passive' });

  const vm = buildHealthVM({ accountId: acc, filter: 'imports' });
  assert.strictEqual(vm.timeline.length, 1);
  assert.match(vm.timeline[0].sentence, /via capture/i);
  assert.match(vm.timeline[0].sentence, /42 rows/);
  assert.match(vm.timeline[0].sentence, /Spotify/i);
});

// 24. timeline sentence: import via API
test('24: timeline sentence: import via API when source_origin=api', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'apple', row_count: 1, source_origin: 'api' });

  const vm = buildHealthVM({ accountId: acc, filter: 'imports' });
  assert.match(vm.timeline[0].sentence, /via API/i);
  assert.match(vm.timeline[0].sentence, /1 row[^s]/);
});

// 25. timeline sentence: import CSV (default/null source_origin)
test('25: timeline sentence: import CSV when source_origin is null', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'amazon', row_count: 5, source_origin: null });

  const vm = buildHealthVM({ accountId: acc, filter: 'imports' });
  assert.match(vm.timeline[0].sentence, /CSV import/i);
});

// 26. timeline sentence: system event uses message field
test('26: timeline sentence: system event uses message field when present', () => {
  const db = freshDb();
  const msg = 'SQLite mirror write failed on post save';
  seedHealthEvent(db, { message: msg, error_code: 'E_SQLITE_MIRROR_FAILURE' });

  const vm = buildHealthVM({ filter: 'system' });
  assert.strictEqual(vm.timeline.length, 1);
  assert.strictEqual(vm.timeline[0].sentence, msg);
});

// 27. timeline: failed runs carry tech block; success do not
test('27: timeline: failed runs have tech, success runs do not', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedRun(db, { account_id: acc, status: 'failed', error_code: 'E_RATE_LIMITED' });
  seedRun(db, { account_id: acc, status: 'success' });

  const vm = buildHealthVM({ accountId: acc, filter: 'all' });
  const failed = vm.timeline.find(e => e.status === 'failed');
  const success = vm.timeline.find(e => e.status === 'success');
  assert.ok(failed && failed.tech, 'failed entry has tech block');
  assert.ok(!success || !success.tech, 'success entry has no tech block');
});

// 28. timeline: system events always carry tech block
test('28: timeline: system events always carry tech block', () => {
  const db = freshDb();
  seedHealthEvent(db, { error_code: 'E_SQLITE_MIRROR_FAILURE' });

  const vm = buildHealthVM({ filter: 'system' });
  assert.ok(vm.timeline[0].tech, 'system event has tech block');
  assert.ok(vm.timeline[0].tech.code, 'tech block has code field');
});

// 29. accountId scoping: runs scoped; NULL-account health_events always included
test('29: accountId scoping — NULL-account health_events always included', () => {
  const db = freshDb();
  const acc1 = seedAccount(db, uid(), 'Artist 1');
  const acc2 = seedAccount(db, uid(), 'Artist 2');

  // Run for acc1 — should appear
  seedRun(db, { account_id: acc1, status: 'failed', error_code: 'E_RATE_LIMITED' });
  // Run for acc2 — should NOT appear when scoping to acc1
  seedRun(db, { account_id: acc2, status: 'failed', error_code: 'E_RATE_LIMITED' });
  // NULL-account health_event — should always appear
  seedHealthEvent(db, { account_id: null, error_code: 'E_SQLITE_MIRROR_FAILURE' });

  const vm = buildHealthVM({ accountId: acc1, filter: 'all' });
  const accountIds = vm.timeline.map(e => e.accountId);
  // acc2 run should not appear
  assert.ok(!accountIds.includes(acc2), 'acc2 run excluded when scoping to acc1');
  // NULL-account event should appear
  const sysEntries = vm.timeline.filter(e => e.kind === 'system');
  assert.ok(sysEntries.length > 0, 'NULL-account system event always included');

  // Also check attention groups: acc2 run should not appear
  const attentionAccounts = vm.attention.flatMap(g => g.runIds.length > 0 ? [g.accountId] : []);
  assert.ok(!attentionAccounts.includes(acc2), 'acc2 run excluded from attention');
});

// 30. accountId scoping: stream_imports scoped to account
test('30: stream_imports scoped to accountId', () => {
  const db = freshDb();
  const acc1 = seedAccount(db, uid(), 'Artist 1');
  const acc2 = seedAccount(db, uid(), 'Artist 2');
  seedImport(db, { account_id: acc1, service: 'spotify' });
  seedImport(db, { account_id: acc2, service: 'apple' });

  const vm = buildHealthVM({ accountId: acc1, filter: 'imports' });
  assert.strictEqual(vm.timeline.length, 1);
  assert.strictEqual(vm.timeline[0].platformKey, 'spotify');
});

// 31. lastCollection: max of run finished_at and import created_at
test('31: lastCollection is most recent of run and import', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const runTs  = ago(2 * H);
  const impTs  = ago(1 * H);  // more recent
  seedRun(db, { account_id: acc, status: 'success', platform_key: 'tiktok', finished_at: runTs, started_at: runTs });
  seedImport(db, { account_id: acc, service: 'spotify', created_at: impTs });

  const vm = buildHealthVM({ accountId: acc });
  assert.ok(vm.lastCollection, 'lastCollection should not be null');
  assert.strictEqual(vm.lastCollection.at, impTs, 'import is more recent');
  assert.strictEqual(vm.lastCollection.via, 'import');
});

// 32. lastCollection: source_origin='passive' → via='capture'
test('32: lastCollection: passive origin → via=capture', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'spotify', source_origin: 'passive' });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.lastCollection.via, 'capture');
});

// 33. lastCollection: source_origin='api' → via='api'
test('33: lastCollection: api origin → via=api', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'spotify', source_origin: 'api' });

  const vm = buildHealthVM({ accountId: acc });
  assert.strictEqual(vm.lastCollection.via, 'api');
});

// 34. lastCollection: null when no runs or imports
test('34: lastCollection is null when no runs or imports', () => {
  const db = freshDb();
  seedAccount(db);
  const vm = buildHealthVM();
  assert.strictEqual(vm.lastCollection, null);
});

// 35. sessions and connections are passthrough from live
test('35: sessions and connections are passthrough from live', () => {
  freshDb();
  const liveSessions = { checkedAt: now(), platforms: [{ platform: 'tiktok', ok: true, code: null }] };
  const liveConns    = { total: 4, ok: 3, worst: { platform: 'youtube', code: 'YOUTUBE_QUOTA_EXCEEDED' } };

  const vm = buildHealthVM({}, { sessions: liveSessions, connections: liveConns });
  assert.deepStrictEqual(vm.sessions, liveSessions);
  assert.deepStrictEqual(vm.connections, liveConns);
});

// HARD-042: a failing live session synthesizes an attention group that carries
// no run/event IDs to ack. Acking it can never stick (it's recomputed from
// live.sessions every load), so the group must be flagged non-dismissable and
// the renderer hides the × — steering the user to the Re-login fix instead.
test('35b: failing session attention group is flagged non-dismissable (HARD-042)', () => {
  freshDb();
  const liveSessions = {
    checkedAt: now(),
    platforms: [{ platform: 'instagram', ok: false, code: 'E_AUTH_REQUIRED' }],
  };

  const vm = buildHealthVM({}, { sessions: liveSessions });
  const sessionGroup = vm.attention.find((g) => g.source === 'session');
  assert.ok(sessionGroup, 'a session-sourced attention group should be synthesized');
  // No ackable IDs exist for a synthesized session group.
  assert.deepStrictEqual(sessionGroup.runIds, []);
  assert.deepStrictEqual(sessionGroup.eventIds, []);
  // The dismiss × must be suppressed by the renderer: this is the read-side flag.
  assert.strictEqual(sessionGroup.dismissable, false,
    'session group must be non-dismissable so the × is hidden');
  assert.strictEqual(sessionGroup.fix, 'relogin',
    'the honest fix path is Re-login, not dismiss');
});

// ── Workspace band tests (HEALTH-WORKSPACE-HONESTY) ───────────────────────────

// 36. NULL-account failure appears in workspaceBand when scoped to an artist
test('36: NULL-account failure appears in workspaceBand', () => {
  const db = freshDb();
  const acc = seedAccount(db, uid(), 'My Artist');
  // NULL-account scheduled umbrella run with a platform key — cannot appear on
  // any artist's health screen, must surface as workspace-level item.
  seedRun(db, {
    account_id: null,
    platform_key: 'spotify',
    status: 'failed',
    error_code: 'SPOTIFY_NOT_CONFIGURED',
    started_at: ago(2 * H),
    finished_at: ago(2 * H),
  });

  const vm = buildHealthVM({ accountId: acc });
  // The active artist's own attention should be empty (no runs for this account)
  assert.strictEqual(vm.attention.length, 0, 'own attention should be empty');
  // The NULL-account run should appear in the workspace band
  assert.ok(vm.workspaceBand.length > 0, 'workspace band should have entries');
  const wsItem = vm.workspaceBand[0];
  assert.ok(wsItem.workspaceBand, 'item should have workspaceBand flag');
  assert.strictEqual(wsItem.accountId, null, 'null-account item has null accountId');
  assert.ok(wsItem.plainCause, 'item should have a plain cause');
});

// 37. Other-artist failure appears in workspaceBand (not in own attention)
test('37: other-artist failure appears in workspaceBand not in own attention', () => {
  const db = freshDb();
  const myAcc    = seedAccount(db, uid(), 'My Artist');
  const otherAcc = seedAccount(db, uid(), 'Delia Marsh');
  // Failure for the OTHER artist
  seedRun(db, {
    account_id: otherAcc,
    platform_key: 'tiktok',
    status: 'failed',
    error_code: 'TIKTOK_AUTH_REQUIRED',
    started_at: ago(1 * H),
    finished_at: ago(1 * H),
  });
  // Success for MY artist (just to confirm it doesn't contaminate)
  seedRun(db, { account_id: myAcc, status: 'success' });

  const vm = buildHealthVM({ accountId: myAcc });
  // Own artist: only success run → no attention groups
  assert.strictEqual(vm.attention.filter(g => g.source === 'scrape').length, 0,
    'own attention must not contain other-artist failure');
  // Workspace band: other-artist failure should appear
  const othersInBand = vm.workspaceBand.filter(g => g.accountId === otherAcc);
  assert.ok(othersInBand.length > 0, 'other-artist failure should appear in workspace band');
  // The band item should carry the other artist name
  assert.strictEqual(othersInBand[0].accountName, 'Delia Marsh');
  // Switch-artist affordance should be set
  assert.strictEqual(othersInBand[0].switchArtistId, otherAcc);
});

// 38. SCOPE-1: countFailedLast24h and loadActivity are artist-scoped when
// accountId is provided; workspace-wide when no accountId is given.
test('38: countFailedLast24h parity with loadActivity on same workspace fixture', () => {
  const db = freshDb();
  const acc1 = seedAccount(db, uid(), 'Artist 1');
  const acc2 = seedAccount(db, uid(), 'Artist 2');
  // 3 unacknowledged failures in 24h across 2 artists (acc1: 1, acc2: 2)
  seedRun(db, { account_id: acc1, status: 'failed', error_code: 'E_RATE_LIMITED', started_at: ago(1 * H) });
  seedRun(db, { account_id: acc2, status: 'failed', error_code: 'TIKTOK_AUTH_REQUIRED', started_at: ago(2 * H) });
  seedRun(db, { account_id: acc2, status: 'failed', error_code: 'TIKTOK_AUTH_REQUIRED', started_at: ago(3 * H) });

  // Workspace-wide (no accountId): both functions return 3.
  const wsDirectCount = countFailedLast24h(db);
  const wsActivityVm  = loadActivity();
  assert.strictEqual(wsDirectCount, wsActivityVm.failedLast24h,
    'countFailedLast24h must equal loadActivity.failedLast24h (workspace-wide)');
  assert.strictEqual(wsDirectCount, 3, 'should count 3 workspace-wide failures');

  // Artist-scoped (accountId=acc1): both return 1 (only acc1's failure).
  const a1DirectCount = countFailedLast24h(db, acc1);
  const a1ActivityVm  = loadActivity({ accountId: acc1 });
  const a1HealthVm    = buildHealthVM({ accountId: acc1 });
  assert.strictEqual(a1DirectCount, 1, 'acc1 scoped direct count should be 1');
  assert.strictEqual(a1ActivityVm.failedLast24h, 1,
    'acc1 scoped loadActivity.failedLast24h should be 1');
  assert.strictEqual(a1HealthVm.counts.failed24h, 1,
    'acc1 scoped health counts.failed24h should be 1 (SCOPE-1)');

  // Artist-scoped (accountId=acc2): both return 2.
  const a2HealthVm = buildHealthVM({ accountId: acc2 });
  assert.strictEqual(a2HealthVm.counts.failed24h, 2,
    'acc2 scoped health counts.failed24h should be 2 (SCOPE-1)');
});

// 39. workspaceBand is empty when no accountId is provided (workspace-unscoped call)
test('39: workspaceBand is empty when no accountId provided', () => {
  const db = freshDb();
  seedAccount(db, uid(), 'Any Artist');
  seedRun(db, { account_id: null, platform_key: 'spotify', status: 'failed',
    error_code: 'SPOTIFY_NOT_CONFIGURED', started_at: ago(H) });

  const vm = buildHealthVM(); // no accountId
  assert.deepStrictEqual(vm.workspaceBand, [],
    'workspaceBand should be empty when no accountId scoping');
});

// 40. empty skeleton includes workspaceBand:[]
test('40: DB unavailable returns empty skeleton with workspaceBand:[]', () => {
  closeDatabase();
  const vm = buildHealthVM();
  assert.deepStrictEqual(vm.workspaceBand, [],
    'empty skeleton should have workspaceBand:[]');
  // re-establish for subsequent tests
  freshDb();
});

// ── Platform label quality (Item 4: SoundCloud capitalization) ────────────────

// 41. Import sentence uses canonical platform display name (SoundCloud not Soundcloud)
test('41: import sentence uses canonical display names — SoundCloud not Soundcloud', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'soundcloud', row_count: 7, source_origin: null });

  const vm = buildHealthVM({ accountId: acc, filter: 'imports' });
  assert.strictEqual(vm.timeline.length, 1);
  // Must say 'SoundCloud' not 'Soundcloud'
  assert.ok(vm.timeline[0].sentence.includes('SoundCloud'),
    'sentence must use canonical SoundCloud capitalisation');
  assert.ok(!vm.timeline[0].sentence.includes('Soundcloud'),
    'sentence must NOT use wrong Soundcloud capitalisation');
});

// 42. Timeline platformLabel for soundcloud import uses canonical 'SoundCloud'
test('42: import timeline platformLabel is canonical SoundCloud', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  seedImport(db, { account_id: acc, service: 'soundcloud', row_count: 3, source_origin: 'passive' });

  const vm = buildHealthVM({ accountId: acc, filter: 'imports' });
  assert.strictEqual(vm.timeline.length, 1);
  assert.strictEqual(vm.timeline[0].platformLabel, 'SoundCloud',
    'platformLabel must be SoundCloud');
});
