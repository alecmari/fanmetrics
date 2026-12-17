'use strict';

// optimize-16 w1ai integrator A (2026-09-25) — the collection read models
// (presentation/collection/**) after the w1a verifier's findings:
//   1 · ONE overdue rule: an 'aging' collector (one to three intervals old) is
//       "Incomplete · overdue", never "Current", and the queue lists exactly
//       the overdue ones (collector-status isOverdue);
//   2 · §6.7 run detail: duration with "close to the 5-minute limit" within
//       15%, and the browser step strip from scrape_meta.steps;
//   3 · §6.8 health events as standing facts: the YouTube Music identity
//       stream is one line on its card; canaries are day marks with a plain
//       line; the attention count leaves out what cleared automatically;
//   4 · an empty or schema-less database gives weeks [] (never undated
//       columns);
//   5 · the map judges every week of an era against the ceiling stated on
//       its row.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DIR = path.join(__dirname, '..', 'electron/v2/read-models/presentation/collection');
const cs = require(path.join(DIR, 'collector-status.js'));
const queue = require(path.join(DIR, 'capture-queue.js'));
const map = require(path.join(DIR, 'coverage-map.js'));
const ledger = require(path.join(DIR, 'run-ledger.js'));

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const skipClone = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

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
  base_platform TEXT, raw_json TEXT NOT NULL, captured_at TEXT NOT NULL);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers_source TEXT, recent_posts_sampled INTEGER);
CREATE TABLE release_metric_points (account_id TEXT, platform_key TEXT, captured_at TEXT);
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

function db0() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  return { db, ins };
}

// A by-hand artist (weekly sweeps) with For-Artists captures and a YouTube
// Music connection whose every run raises the identity event the next clears.
function seedWeekly() {
  const { db, ins } = db0();
  const A = 'artist-a';
  ins('accounts', { id: A, name: 'Artist A' });
  ins('account_platforms', { account_id: A, platform_key: 'youtubemusic', base_platform: 'youtubemusic' });
  ins('account_platforms', { account_id: A, platform_key: 'instagram', base_platform: 'instagram' });
  const days = ['2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21'];
  for (const d of days) {
    for (const pk of ['youtubemusic', 'instagram']) {
      ins('scrape_runs', { id: `${pk}-${d}`, account_id: A, platform_key: pk, run_type: 'dashboard', status: 'success',
        started_at: `${d}T18:00:00.000Z`, finished_at: `${d}T18:00:05.000Z`, duration_ms: 5000, meta_json: '{"items":20}' });
    }
    ins('stream_imports', { id: `sp-${d}`, account_id: A, service: 'spotify', created_at: `${d}T19:00:00.000Z`, source_origin: 'passive' });
  }
  // The identity stream: raised during each YTM run (just before its finish),
  // acknowledged by the NEXT run's finish (auto-calm). The newest is open.
  days.forEach((d, i) => {
    const next = days[i + 1];
    ins('health_events', {
      id: `id-${d}`, occurred_at: `${d}T18:00:04.900Z`, source: 'identity-writeback', error_code: 'E_IDENTITY_CAPTURE_WITHOUT_PROVENANCE',
      account_id: A, platform_key: 'youtubemusic', message: 'a youtubemusic identity was captured with no provenance marker',
      detail_json: JSON.stringify({ base_platform: 'youtubemusic', captured_id: 'UCHpfYuMafDRlvVJyynY-YMW' }),
      acknowledged_at: next ? `${next}T18:00:05.010Z` : null,
    });
  });
  return { db, A };
}

// ── 1 · one overdue rule ────────────────────────────────────────────────────

test('overdue: aging is "Incomplete · overdue", never "Current"; the queue lists exactly the overdue captures', () => {
  const { db } = seedWeekly();
  const NOW = '2026-10-03T15:00:00Z'; // 12 days after the last sweep, weekly cadence
  const s = cs.loadCollectorStatus({ db, now: NOW });
  const a = s.artists[0];
  const sp = a.connections.find((c) => c.key === 'team:spotify');
  assert.deepEqual([sp.freshness, sp.overdue, sp.grade, sp.gradeReason], ['aging', true, 'incomplete', 'overdue']);
  assert.equal(sp.gradeLine, 'Incomplete · overdue: last collected Sep 21 (12 days ago; you aim for weekly)');
  const ig = a.connections.find((c) => c.key === 'auto:instagram');
  assert.deepEqual([ig.freshness, ig.overdue, ig.grade], ['aging', true, 'incomplete']);
  for (const c of a.connections) {
    if (c.grade === 'current') assert.equal(cs.isOverdue(c), false, `${c.key}: Current is never overdue`);
    if (cs.isOverdue(c)) assert.notEqual(c.grade, 'current', c.key);
  }
  const q = queue.loadCaptureQueue({ db, now: NOW });
  const queued = q.items.filter((i) => i.reasonCode === 'capture_overdue').map((i) => i.key);
  assert.deepEqual(queued, ['account:spotify']);
  assert.equal(q.upToDate, null, 'nothing is "up to date" while it is overdue');
  const m = map.loadCoverageMap({ db, now: NOW });
  const rows = m.artists[0].lanes.flatMap((l) => l.rows);
  assert.equal(rows.find((r) => r.key === 'team:spotify:account').now.line, 'Incomplete · Sep 21');
  assert.equal(rows.find((r) => r.key === 'auto:instagram:account').now.grade, 'incomplete');
  // Within its interval, the same connection is Current and not queued.
  const fresh = cs.loadCollectorStatus({ db, now: '2026-09-25T15:00:00Z' }).artists[0].connections.find((c) => c.key === 'team:spotify');
  assert.deepEqual([fresh.overdue, fresh.grade, fresh.gradeLine], [false, 'current', 'Current']);
  assert.equal(queue.loadCaptureQueue({ db, now: '2026-09-25T15:00:00Z' }).items.some((i) => i.key === 'account:spotify'), false);
  // Past three intervals it is Missing (still overdue, still queued).
  const late = cs.loadCollectorStatus({ db, now: '2026-10-25T15:00:00Z' }).artists[0].connections.find((c) => c.key === 'team:spotify');
  assert.deepEqual([late.freshness, late.overdue, late.grade], ['stale', true, 'missing']);
  db.close();
});

test('overdue: isOverdue reads the field, and judges a hand-built connection from its freshness', () => {
  assert.equal(cs.isOverdue({ overdue: false, freshness: 'aging' }), false);
  assert.equal(cs.isOverdue({ freshness: 'aging' }), true);
  assert.equal(cs.isOverdue({ freshness: 'stale' }), true);
  assert.equal(cs.isOverdue({ freshness: 'fresh' }), false);
  assert.equal(cs.isOverdue(null), false);
});

test('CLONE overdue (the verifier\'s repro, now Oct 3): every queued capture is graded overdue, no Current is queued', { skip: skipClone }, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const NOW = '2026-10-03T15:00:00Z';
    const s = cs.loadCollectorStatus({ db, now: NOW, accountId: MAX });
    const conns = s.artists[0].connections;
    for (const k of ['team:spotify', 'team:amazon', 'team:pandora']) {
      const c = conns.find((x) => x.key === k);
      assert.deepEqual([c.grade, c.gradeReason], ['incomplete', 'overdue'], k);
      assert.match(c.gradeLine, /^Incomplete · overdue: last collected Sep 21 \(12 days ago; you aim for weekly\)$/);
    }
    for (const c of conns) if (c.grade === 'current') assert.equal(cs.isOverdue(c), false, c.key);
    const q = queue.loadCaptureQueue({ db, now: NOW, accountId: MAX });
    for (const it of q.items.filter((i) => i.reasonCode === 'capture_overdue' || i.reasonCode === 'pitching_checkin')) {
      const c = conns.find((x) => x.key === `team:${it.key.split(':')[1]}`);
      assert.ok(c && c.grade !== 'current' && cs.isOverdue(c), `${it.key} is queued, so it is graded overdue`);
    }
  } finally {
    db.close();
  }
});

// ── 2 · §6.7 run detail ─────────────────────────────────────────────────────

test('§6.7 duration: "close to the 5-minute limit" within 15%; the browser read\'s own window is judged first', () => {
  const run = (ms) => ({ id: 'r', status: 'success', started_at: '2026-09-21T18:00:00.000Z', finished_at: '2026-09-21T18:05:00.000Z', duration_ms: ms });
  assert.equal(cs.runDuration(run(250000)).nearLimit, false);
  const near = cs.runDuration(run(255000));
  assert.equal(near.nearLimit, true);
  assert.equal(near.line, 'The run took 4 min 15 s · close to the 5-minute limit');
  assert.equal(cs.runDuration(run(300020)).nearLimit, true, 'a timed-out read lands a few ms past the limit');
  // A long RUN is stated, never called over the scrape limit (it can include waiting its turn).
  const long = cs.runDuration(run(1072773));
  assert.deepEqual([long.nearLimit, long.line], [false, 'The run took 17 min 53 s']);
  // The read's own window wins when the browser reader recorded it.
  const read = cs.runDuration(run(607606), { scrapeStartedAt: '2026-06-12T04:17:34.991Z', scrapeCompletedAt: '2026-06-12T04:17:41.807Z' });
  assert.deepEqual([read.basis, read.readMs, read.nearLimit, read.line], ['read', 6816, false, 'The read took 7 s']);
  assert.equal(cs.runDuration({ id: 'x', status: 'failed' }), null, 'no duration recorded: none invented');
  assert.equal(cs.CONSTANTS.SCRAPE_LIMIT_MS, 5 * 60 * 1000);
});

test('§6.7 step strip: the browser reader\'s own steps in plain words; none invented for other runs', () => {
  const strip = cs.stepStrip({ steps: [
    { name: 'launch_context', status: 'success', duration_ms: 479 },
    { name: 'load_profile', status: 'success', duration_ms: 2413 },
    { name: 'collect_posts', status: 'failed', duration_ms: 919 },
    { name: 'some_new_step', status: 'success', duration_ms: 0 },
  ] });
  assert.deepEqual(strip.steps.map((s) => s.label), ['Open the browser', 'Load the profile', 'Collect the posts', 'Some new step']);
  assert.equal(strip.failedStep, 'collect_posts');
  assert.equal(strip.line, 'Open the browser · Load the profile (2 s) · Collect the posts · Some new step');
  assert.equal(cs.stepStrip(null), null);
  assert.equal(cs.stepStrip({ steps: [] }), null);
  // gradeRun carries it, with the run type and commentsFailed.
  const g = cs.gradeRun({ id: 'r1', status: 'success', run_type: 'scheduled', started_at: '2026-09-24T16:00:58.708Z', finished_at: '2026-09-24T16:01:24.000Z',
    duration_ms: 25292, meta_json: '{"items":18,"commentsFailed":2}' }, [], { family: 'custom_browser', steps: [{ name: 'launch_context', status: 'success', duration_ms: 1500 }] });
  assert.deepEqual([g.runType, g.commentsFailed, g.family, g.stepStrip.line, g.duration.line],
    ['scheduled', 2, 'custom_browser', 'Open the browser (2 s)', 'The run took 25 s']);
});

test('CLONE §6.7: Delia\'s newest Facebook run carries its read time and step strip in the ledger', { skip: skipClone }, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const l = ledger.loadRunLedger({ db, now: '2026-09-25T15:00:00Z', accountId: DELIA });
    const fb = l.artists[0].connections.find((c) => c.key === 'auto:facebook');
    // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
    // Sep 27); recomputed by SQL on scrape_runs for Delia/facebook,
    // run_type != 'comments': the newest row is
    // 2026-09-27T16:00:55.839Z, status success — was Sep 24, now Sep 27.
    assert.equal(fb.latest.day, '2026-09-27');
    assert.equal(fb.latest.duration.basis, 'read');
    assert.match(fb.latest.duration.line, /^The read took \d+ s$/);
    assert.equal(fb.latest.stepStrip.steps[0].label, 'Open the browser');
    assert.equal(fb.latest.stepStrip.failedStep, null);
  } finally {
    db.close();
  }
});

// ── 3 · §6.8 health events as standing facts ───────────────────────────────

test('§6.8 standing fact: the identity stream is ONE line on the YouTube Music card; the attention count leaves it out', () => {
  const { db } = seedWeekly();
  const s = cs.loadCollectorStatus({ db, now: '2026-09-25T15:00:00Z' });
  const a = s.artists[0];
  assert.deepEqual(a.health.events, { auto: 4, dismissed: 0, open: 1 });
  assert.equal(a.health.standing.length, 1);
  const f = a.health.standing[0];
  assert.equal(f.code, 'identity_unverified');
  assert.equal(f.line, 'Channel identity unverified since Aug 24: the collector reads channel UCHpfY… each run but does not say how, so it is not stored as this connection\'s id. Numbers are matched by the channel URL.');
  const ytm = a.connections.find((c) => c.key === 'auto:youtubemusic');
  assert.deepEqual(ytm.standingFacts.map((x) => x.line), [f.line], 'said once, on its own card');
  assert.equal(ytm.grade, 'current', 'a standing fact is not a failed collection');
  assert.equal(a.health.attention.count, 0);
  assert.equal(a.health.attention.line, 'Nothing needs attention · 4 cleared automatically when a later run succeeded · 0 dismissed by you');
  assert.doesNotMatch(a.health.attention.line, /acknowledged/i);
  db.close();
});

test('§6.8 attention: an open one-off counts; a dismissed one never does; a stream that stopped is no longer standing', () => {
  const { db, ins, } = (() => { const x = seedWeekly(); return { db: x.db, ins: (t, r) => { const k = Object.keys(r); x.db.prepare(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((q) => r[q])); } }; })();
  ins('health_events', { id: 'x1', occurred_at: '2026-09-22T10:00:00.000Z', source: 'sessions', error_code: 'E_SESSION_WRITE_FAILED', account_id: 'artist-a', platform_key: 'instagram', message: 'cookie write failed' });
  ins('health_events', { id: 'x2', occurred_at: '2026-09-10T10:00:00.000Z', source: 'sessions', error_code: 'E_OTHER', account_id: 'artist-a', platform_key: 'instagram', message: 'x', acknowledged_at: '2026-09-11T09:00:00.000Z' });
  let h = cs.loadCollectorStatus({ db, now: '2026-09-25T15:00:00Z' }).artists[0].health;
  assert.equal(h.attention.count, 1);
  assert.deepEqual(h.attention.items.map((i) => i.id), ['x1']);
  assert.equal(h.events.dismissed, 1, 'acknowledged far from any success finish: dismissed by the owner');
  assert.match(h.attention.line, /^1 needs attention · /);
  // A later YTM success with no identity event: the stream has stopped, so it is no longer a standing fact.
  db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at, meta_json)
    VALUES ('ytm-late', 'artist-a', 'youtubemusic', 'dashboard', 'success', '2026-09-24T18:00:00.000Z', '2026-09-24T18:00:05.000Z', '{}')`).run();
  h = cs.loadCollectorStatus({ db, now: '2026-09-25T15:00:00Z' }).artists[0].health;
  assert.equal(h.standing.length, 0);
  db.close();
});

test('§6.8 canary: a day mark with a plain line from the run\'s own warning, cleared automatically', () => {
  const { db, ins } = db0();
  ins('accounts', { id: 'm', name: 'M' });
  ins('account_platforms', { account_id: 'm', platform_key: 'tiktok', base_platform: 'tiktok' });
  ins('scrape_runs', { id: 'tt', account_id: 'm', platform_key: 'tiktok', run_type: 'dashboard', status: 'success', started_at: '2026-08-06T16:42:30.646Z', finished_at: '2026-08-06T16:42:51.525Z' });
  ins('scrape_runs', { id: 'tt2', account_id: 'm', platform_key: 'tiktok', run_type: 'dashboard', status: 'success', started_at: '2026-08-06T16:43:30.000Z', finished_at: '2026-08-06T16:44:11.346Z' });
  ins('raw_scrape_results', { run_id: 'tt', account_id: 'm', platform_key: 'tiktok', captured_at: '2026-08-06T16:42:51.489Z',
    raw_json: JSON.stringify({ warnings: [{ code: 'TIKTOK_NO_POSTS_DISCOVERED', total_posts_reported: 269 }] }) });
  ins('health_events', { id: 'he1', occurred_at: '2026-08-06T16:42:51.525Z', source: 'drift-canary', error_code: 'E_SCRAPE_DRIFT_DETECTED', account_id: 'm', platform_key: 'tiktok',
    message: 'Drift detected on tiktok: no_posts (recent_posts)', detail_json: JSON.stringify({ field: 'recent_posts', current: 0, runId: 'tt', kind: 'no_posts' }), acknowledged_at: '2026-08-06T16:44:11.346Z' });
  const h = cs.loadCollectorStatus({ db, now: '2026-09-25T15:00:00Z' }).artists[0].health;
  assert.deepEqual(h.canaries.map((c) => [c.day, c.line, c.cleared]), [['2026-08-06', 'output looked broken: 0 posts against 269 reported', 'auto']]);
  assert.equal(h.attention.count, 0);
  const cell = map.loadCoverageMap({ db, now: '2026-09-25T15:00:00Z', weeks: 12 }).artists[0].lanes.flatMap((l) => l.rows)[0]
    .cells.find((c) => c.week === '2026-08-03');
  assert.ok(cell.overlays.includes('canary'));
  assert.equal(cell.marks.find((k) => k.type === 'canary').line, 'output looked broken: 0 posts against 269 reported');
  db.close();
});

test('CLONE §6.8: Delia\'s card reads the spec\'s identity line; neither artist has anything needing attention', { skip: skipClone }, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const s = cs.loadCollectorStatus({ db, now: '2026-09-25T15:00:00Z' });
    const kit = s.artists.find((a) => a.accountId === DELIA);
    const ytm = kit.connections.find((c) => c.key === 'auto:youtubemusic');
    assert.deepEqual(ytm.standingFacts.map((f) => f.line), [
      'Channel identity unverified since Aug 22: the collector reads channel UCHpfY… each run but does not say how, so it is not stored as this connection\'s id. Numbers are matched by the channel URL.',
    ]);
    for (const a of s.artists) assert.equal(a.health.attention.count, 0, `${a.name}: every identity event cleared automatically or is the standing fact`);
    const max = s.artists.find((a) => a.accountId === MAX);
    assert.deepEqual(max.health.canaries.map((c) => c.line), ['output looked broken: 0 posts against 269 reported']);
  } finally {
    db.close();
  }
});

// ── 4 · empty and schema-less databases ────────────────────────────────────

test('empty or schema-less database: weeks [] (never undated columns), no artists, nothing throws', () => {
  const empty = db0().db;
  for (const opts of [{ db: empty }, { db: empty, now: '2026-09-25T15:00:00Z' }]) {
    const m = map.loadCoverageMap(opts);
    assert.deepEqual(m.weeks, [], JSON.stringify(Object.keys(opts)));
    assert.deepEqual(m.artists, []);
  }
  const bare = new DatabaseSync(':memory:');
  const m2 = map.loadCoverageMap({ db: bare });
  assert.deepEqual([m2.weeks, m2.artists, m2.now], [[], [], null]);
  assert.deepEqual(cs.loadCollectorStatus({ db: bare }).artists, []);
  assert.deepEqual(queue.loadCaptureQueue({ db: bare }).items, []);
  assert.deepEqual(ledger.loadRunLedger({ db: bare }).artists, []);
  // An artist with data keeps real dated weeks.
  const { db } = seedWeekly();
  const m3 = map.loadCoverageMap({ db });
  assert.equal(m3.weeks.length, 12);
  assert.ok(m3.weeks.every((w) => /^\d{4}-\d{2}-\d{2}$/.test(w)));
  empty.close(); bare.close(); db.close();
});

// ── 5 · the map judges a week against its row's own ceiling ────────────────

test('coverage: every week of an era is judged against the ceiling stated on its row (17 under "up to 18" is partial)', () => {
  const { db, ins } = db0();
  ins('accounts', { id: 'k', name: 'K' });
  ins('account_platforms', { account_id: 'k', platform_key: 'facebook', base_platform: 'facebook' });
  const reads = [['2026-08-18', 17], ['2026-08-25', 17], ['2026-09-01', 17], ['2026-09-08', 18], ['2026-09-15', 18], ['2026-09-22', 18]];
  for (const [d, n] of reads) {
    ins('scrape_runs', { id: `fb-${d}`, account_id: 'k', platform_key: 'facebook', run_type: 'scheduled', status: 'success', started_at: `${d}T16:00:00.000Z`, finished_at: `${d}T16:01:00.000Z`, meta_json: JSON.stringify({ items: n }) });
    ins('raw_scrape_results', { run_id: `fb-${d}`, account_id: 'k', platform_key: 'facebook', captured_at: `${d}T16:01:00.000Z`,
      raw_json: JSON.stringify({ warnings: [{ code: 'FACEBOOK_PARTIAL_POST_COLLECTION', requested_posts: 20, collected_posts: n }] }) });
  }
  const row = map.loadCoverageMap({ db, now: '2026-09-25T15:00:00Z', weeks: 6 }).artists[0].lanes.flatMap((l) => l.rows)[0];
  assert.equal(row.note, 'reads up to 18 of 20');
  const by = Object.fromEntries(row.cells.map((c) => [c.week, c]));
  assert.deepEqual([by['2026-08-31'].state, by['2026-08-31'].count.ceiling], ['partial', 18]);
  assert.deepEqual([by['2026-09-07'].state, by['2026-09-07'].count.ceiling], ['measured', 18]);
  db.close();
});
