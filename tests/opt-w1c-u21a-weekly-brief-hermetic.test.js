'use strict';

// tests/opt-w1c-u21a-weekly-brief-hermetic.test.js — optimize-16 wave 1c, unit
// 2.1a (2026-09-25). The weekly brief read model's rules on an in-memory
// node:sqlite DB, so they hold on every machine (the clone file pins the real
// figures). The rows below are SYNTHETIC test fixtures (round numbers, named
// "Quiet Artist" / "Jump Artist"); nothing here is a product value.
//
// Pins: a quiet week is a valid result ("Steady week" only with zero cards);
// an unusual follower move becomes a templated card with its two readings; a
// rolling gauge is never growth and never tinted; a missing reading is never
// a 0; nothing is "new" without a last-seen stamp; the honest empty states
// (no DB, no artist, no captures); pitches in age bands with "Date unknown";
// real decisions vs the history import; open tasks only once migration 058
// exists; and the module is read-only (no writes, no IPC).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const MODULE = path.join(__dirname, '..', 'electron/v2/read-models/weekly-brief-read-model.js');
const B = require(MODULE);
const T = require('../electron/v2/read-models/presentation/timing-context.js');

const QUIET = 'acc-quiet';
const JUMP = 'acc-jump';
const EMPTY = 'acc-empty';
const NOW = '2026-09-25T15:00:00Z';

const SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
  label TEXT, username TEXT, persona_id TEXT);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers INTEGER, followers_source TEXT, monthly_listeners INTEGER, payload_json TEXT);
CREATE TABLE release_metric_points (account_id TEXT, release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
  source TEXT, payload_json TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, release_date TEXT);
CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
  caption TEXT, url TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
CREATE TABLE pitch_submissions (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, track_title TEXT,
  date_pitched TEXT, date_resolved TEXT, status TEXT);
CREATE TABLE pitch_status_events (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, track_title TEXT, playlist_name TEXT,
  old_status TEXT, new_status TEXT, occurred_at TEXT, seen INTEGER DEFAULT 0, acknowledged_at TEXT);
CREATE TABLE goals (id TEXT PRIMARY KEY, account_id TEXT, type TEXT, title TEXT, target REAL, window_unit TEXT,
  window_anchor TEXT, marker TEXT, platform TEXT, metric_key TEXT, baseline_value REAL, baseline_at TEXT, status TEXT,
  created_at TEXT, archived_at TEXT);
CREATE TABLE journal_notes (id TEXT PRIMARY KEY, account_id TEXT, scope_type TEXT, scope_ref TEXT, body TEXT,
  pinned INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
`;

// Weekly Mondays from Jun 29 to Sep 21, 2026 (13 readings).
const WEEKS = Array.from({ length: 13 }, (_, i) => new Date(Date.parse('2026-06-29T00:00:00Z') + i * 7 * 86400000).toISOString().slice(0, 10));
const STEADY_HOPS = [8, 12, 9, 11, 10, 7, 13, 10, 9, 11, 12, 10]; // 12 hops between 13 readings

function levels(start, hops) {
  const out = [start];
  for (const h of hops) out.push(out[out.length - 1] + h);
  return out;
}

function seed({ taskColumns = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  if (taskColumns) {
    db.exec("ALTER TABLE journal_notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note'; ALTER TABLE journal_notes ADD COLUMN due TEXT; ALTER TABLE journal_notes ADD COLUMN done_at TEXT;");
  }
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  ins('accounts', { id: QUIET, name: 'Quiet Artist' });
  ins('accounts', { id: JUMP, name: 'Jump Artist' });
  ins('accounts', { id: EMPTY, name: 'Empty Artist' });
  ins('accounts', { id: 'acc-archived', name: 'Gone', archived_at: '2026-05-01T00:00:00Z' });
  for (const id of [QUIET, JUMP]) {
    ins('personas', { id: `p-${id}`, account_id: id, name: `${id} persona`, is_primary: 1 });
    ins('account_platforms', { account_id: id, platform_key: 'instagram', base_platform: 'instagram', username: 'someartist', persona_id: `p-${id}` });
  }
  // Quiet: +7..+13 a week, one missing reading (null) mid-series.
  const q = levels(5000, STEADY_HOPS);
  WEEKS.forEach((d, i) => ins('daily_snapshots', {
    account_id: QUIET, platform_key: 'instagram', base_platform: 'instagram', snapshot_date: d, scraped_at: `${d}T18:00:00.000Z`,
    followers: i === 5 ? null : q[i], followers_source: 'exact',
  }));
  // Jump: the same history, then +900 in the last week.
  const jHops = STEADY_HOPS.slice(0, 11).concat([900]);
  const j = levels(5000, jHops);
  WEEKS.forEach((d, i) => ins('daily_snapshots', {
    account_id: JUMP, platform_key: 'instagram', base_platform: 'instagram', snapshot_date: d, scraped_at: `${d}T18:00:00.000Z`,
    followers: j[i], followers_source: 'exact',
  }));
  // Jump: a Spotify monthly-listener gauge swinging ±40–60, then +600.
  const swings = [50, -40, 60, -50, 45, -55, 40, -45, 50, -60, 55, 600];
  const g = levels(3000, swings);
  WEEKS.forEach((d, i) => ins('daily_snapshots', {
    account_id: JUMP, platform_key: 'spotify', base_platform: 'spotify', snapshot_date: d, scraped_at: `${d}T19:00:00.000Z`,
    monthly_listeners: g[i],
  }));
  // Jump: pitches — two dated pending (Daily Playlists), one undated (SubmitHub), one resolved.
  ins('pitch_submissions', { account_id: JUMP, platform_key: 'dailyplaylists', track_title: 'Song A', date_pitched: '2026-06-01', status: 'pending' });
  ins('pitch_submissions', { account_id: JUMP, platform_key: 'dailyplaylists', track_title: 'Song B', date_pitched: '2026-09-10', status: 'pending' });
  ins('pitch_submissions', { account_id: JUMP, platform_key: 'submithub', track_title: 'Song C', date_pitched: '', status: 'pending' });
  ins('pitch_submissions', { account_id: JUMP, platform_key: 'dailyplaylists', track_title: 'Song D', date_pitched: '2026-05-01', status: 'accepted' });
  // Status events: one real decision seen live, one first-seen import row, one already seen.
  ins('pitch_status_events', { id: 'e1', account_id: JUMP, platform_key: 'dailyplaylists', track_title: 'Song D', playlist_name: 'List One', old_status: 'pending', new_status: 'accepted', occurred_at: '2026-07-16T15:00:00.000Z' });
  ins('pitch_status_events', { id: 'e2', account_id: JUMP, platform_key: 'dailyplaylists', track_title: 'Song E', playlist_name: 'List Two', old_status: null, new_status: 'rejected', occurred_at: '2026-07-16T15:00:00.000Z' });
  ins('pitch_status_events', { id: 'e3', account_id: JUMP, platform_key: 'dailyplaylists', track_title: 'Song F', playlist_name: 'List Three', old_status: 'pending', new_status: 'rejected', occurred_at: '2026-07-10T15:00:00.000Z', seen: 1, acknowledged_at: '2026-07-11T00:00:00Z' });
  if (taskColumns) {
    ins('journal_notes', { id: 'n1', account_id: JUMP, scope_type: 'artist', body: 'Call the venue', kind: 'task', due: '2026-09-30', created_at: '2026-09-20T00:00:00Z', updated_at: '2026-09-20T00:00:00Z' });
    ins('journal_notes', { id: 'n2', account_id: JUMP, scope_type: 'artist', body: 'Done already', kind: 'task', done_at: '2026-09-21T00:00:00Z', created_at: '2026-09-19T00:00:00Z', updated_at: '2026-09-21T00:00:00Z' });
    ins('journal_notes', { id: 'n3', account_id: JUMP, scope_type: 'artist', body: 'Pinned thought', kind: 'note', pinned: 1, created_at: '2026-09-18T00:00:00Z', updated_at: '2026-09-18T00:00:00Z' });
  }
  return db;
}

test('u21a · empty states: no DB, no artist, an archived or unknown artist, an artist with no captures', () => {
  assert.equal(B.loadWeeklyBrief(null, { accountId: QUIET }).reason, 'no_db');
  const db = seed();
  assert.equal(B.loadWeeklyBrief(db, {}).reason, 'no_account');
  assert.equal(B.loadWeeklyBrief(db, { accountId: 'acc-archived', now: NOW }).reason, 'unknown_artist');
  assert.equal(B.loadWeeklyBrief(db, { accountId: 'nope', now: NOW }).ok, false);
  const e = B.loadWeeklyBrief(db, { accountId: EMPTY, now: NOW });
  assert.equal(e.ok, true);
  assert.equal(e.reason, 'no_captures');
  assert.equal(e.masthead.firstRun, 'No captures for Empty Artist yet.');
  assert.deepEqual(e.cards, []);
  assert.equal(e.masthead.line, null, 'no week is invented when nothing was captured');
});

test('u21a · a quiet week is a valid result: zero cards, "Steady week", every steady item names its metric', () => {
  const b = B.loadWeeklyBrief(seed(), { accountId: QUIET, now: NOW });
  assert.equal(b.ok, true);
  assert.deepEqual(b.cards, []);
  assert.equal(b.whatChanged.total, 0);
  assert.equal(b.steady.headline, 'Steady week');
  assert.equal(b.steady.quiet.text, 'No unusual changes for Quiet Artist in the week ending Sep 21.');
  assert.equal(b.masthead.line, 'Week ending Mon Sep 21 · 4 days ago');
  assert.match(b.masthead.leadText, /^No unusual moves/);
  const ig = b.steady.items.find((i) => i.key === 'audience:instagram');
  assert.ok(ig);
  assert.equal(ig.label, 'Instagram followers (@someartist)');
  assert.match(ig.text, /^Instagram followers \(@someartist\): 5,122 · usual ≈ \+11$/);
});

test('u21a · a missing reading is dropped, never read as 0 (evidence, spark, ledger)', () => {
  const b = B.loadWeeklyBrief(seed(), { accountId: QUIET, now: NOW });
  const row = b.ledger.find((r) => r.key === 'social:instagram');
  assert.ok(row);
  assert.equal(row.latest, 5122);
  const nullDay = WEEKS[5];
  const sparkDay = row.spark.find((p) => p.weekEnding === nullDay);
  assert.ok(sparkDay, 'the week is on the spark');
  assert.equal(sparkDay.value, null, 'its missing reading stays missing');
  assert.ok(!row.spark.some((p) => p.value === 0));
  assert.ok(!row.passport.compare || row.passport.compare.to.n === 5122);
});

test('u21a · an unusual follower move is a templated card with both readings, a door and a passport', () => {
  const b = B.loadWeeklyBrief(seed(), { accountId: JUMP, now: NOW });
  const c = b.cards.find((x) => x.id === 'audience:instagram');
  assert.ok(c, 'the +900 week is a card');
  assert.equal(c.kind, 'audience');
  assert.equal(c.jump, true);
  assert.equal(c.tone, 'good');
  assert.equal(c.readings.text, 'Sep 14 → Sep 21 · 7 days');
  assert.equal(c.headline, 'Instagram followers on @someartist rose +900, from 5,112 on Sep 14 to 6,012 on Sep 21 (+17.6%).');
  assert.equal(T.causalVerbIn(c.headline), null);
  assert.ok(c.timing && /No posts on this account between the Sep 14 and Sep 21 readings\./.test(c.timing.lead));
  assert.deepEqual(c.door, {
    route: 'explore',
    params: { section: 'audience', platform: 'instagram', metric: 'followers', from: '2026-09-14', to: '2026-09-21' },
    label: 'Open Instagram in Audience',
  });
  assert.equal(c.passport.metric.kind, 'followers');
  assert.equal(c.passport.whose.artist, 'Jump Artist');
  assert.equal(c.passport.asOf.dataDate, '2026-09-21');
  assert.equal(c.passport.compare.sameSource, true);
  assert.equal(c.isNew, null, 'no stamp, no "New"');
  assert.equal(b.steady.headline, null, '"Steady week" only when there are zero cards');
});

test('u21a · a rolling gauge move is never growth and never tinted', () => {
  const b = B.loadWeeklyBrief(seed(), { accountId: JUMP, now: NOW });
  const g = b.cards.concat(b.alsoUnusual).find((x) => x.id === 'gauge:spotify_ml');
  assert.ok(g);
  assert.equal(g.kind, 'listener_gauge');
  const text = g.headline || g.sentence;
  assert.equal(text, 'Spotify monthly listeners were 3,650 as of Sep 21, vs 3,050 on Sep 14 (+19.7%).');
  assert.doesNotMatch(text, /\brose\b|\bgrew\b|\bgained\b/);
  if (g.headline) assert.equal(g.tone, null);
  assert.equal(g.passport.metric.kind, 'monthly_listeners');
  assert.equal(g.passport.period.recorded, false, 'Spotify never stores the window');
});

test('u21a · last-seen: without a stamp nothing is new; with one, the since line counts what came after', () => {
  const db = seed();
  const none = B.loadWeeklyBrief(db, { accountId: JUMP, now: NOW });
  assert.ok(none.cards.every((c) => c.isNew === null));
  assert.equal(none.masthead.sinceLastSeen, null);
  const later = B.loadWeeklyBrief(db, { accountId: JUMP, now: NOW, lastSeen: '2026-09-22T00:00:00Z' });
  assert.ok(later.cards.every((c) => c.isNew === false), 'every reading predates the stamp');
  const earlier = B.loadWeeklyBrief(db, { accountId: JUMP, now: NOW, lastSeen: '2026-09-18T00:00:00Z' });
  assert.ok(earlier.cards.every((c) => c.isNew === true));
  assert.match(earlier.masthead.sinceLastSeen.text, /^Since Sep 18: /);
});

test('u21a · pitches waiting: age bands from the pitch date to today, and "Date unknown" with its reason', () => {
  const b = B.loadWeeklyBrief(seed(), { accountId: JUMP, now: NOW });
  const pw = b.needsYou.pitchesWaiting;
  assert.equal(pw.total, 3);
  assert.deepEqual(pw.bands.map((x) => [x.key, x.count]), [['over_90', 1], ['under_30', 1], ['date_unknown', 1]]);
  assert.equal(pw.bands[0].text, '1 · "Song A"');
  assert.equal(pw.bands[2].label, "Date unknown (SubmitHub doesn't give a pitch date)");
  assert.match(pw.basis, /ages from the pitch date to Sep 25$/);
});

test('u21a · results you have not seen: real decisions only; first-seen import rows are counted apart', () => {
  const r = B.loadWeeklyBrief(seed(), { accountId: JUMP, now: NOW }).needsYou.results;
  assert.equal(r.unseenCount, 1);
  assert.equal(r.unseen[0].text, '"Song D" accepted on List One (recorded Jul 16, not yet reviewed)');
  assert.equal(r.olderImported.count, 1);
  assert.equal(r.olderImported.text, '1 older result came in with the history import');
});

test('u21a · open tasks come from journal kind "task" (migration 058); before it, none and no error', () => {
  const pre = B.loadWeeklyBrief(seed(), { accountId: JUMP, now: NOW });
  assert.equal(pre.needsYou.tasksAvailable, false);
  assert.deepEqual(pre.needsYou.openTasks, []);
  const post = B.loadWeeklyBrief(seed({ taskColumns: true }), { accountId: JUMP, now: NOW });
  assert.equal(post.needsYou.tasksAvailable, true);
  assert.deepEqual(post.needsYou.openTasks.map((t) => [t.id, t.text, t.due]), [['n1', 'Call the venue', '2026-09-30']]);
  assert.equal(post.needsYou.emptyFooter, null);
  assert.deepEqual(post.notesGoals.pinnedNotes.map((n) => n.id), ['n3'], 'a task is never a pinned note');
  assert.equal(post.notesGoals.openTasksCount, 1, 'said once: Needs you lists them, Notes & goals counts them');
});

test('u21a · formatters: small-base rule, rounded percent, U+2212 minus, compare arrow', () => {
  assert.equal(B.fmtPct(109, 77, false), null, 'base under 100: absolute change only');
  assert.equal(B.fmtPct(8851, 27951, false), '+31.7%');
  assert.equal(B.fmtPct(460, 6260, true), '≈ +7%');
  assert.equal(B.fmtPct(-3, 100000, false), '<0.1%');
  assert.equal(B.fmtSigned(-269), '−269');
  assert.equal(B.fmtSigned(0), '0');
  assert.equal(B.fmtCompare('2026-09-12', '2026-09-20', '2026-09-25'), 'Sep 12 → Sep 20 · 8 days');
});

test('u21a · the module is read-only and has no IPC', () => {
  const src = fs.readFileSync(MODULE, 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\s/i);
  assert.doesNotMatch(src, /ipcMain|require\(['"]electron['"]\)/);
  assert.doesNotMatch(src, /\.run\(/, 'no statement is run for its side effects');
  assert.doesNotMatch(src, /new Date\(\)|Date\.now\(\)/, 'no wall clock: the caller\'s now or the dataset clock');
});
