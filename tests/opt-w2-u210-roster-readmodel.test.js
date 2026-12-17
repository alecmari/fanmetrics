'use strict';

// tests/opt-w2-u210-roster-readmodel.test.js — optimize-16 wave 2b-1, unit
// 2.10 (2026-09-25). The Roster block of electron/v2/read-models/
// workspace-read-model.js (DESIGN-1.6 §5.10, §4.3 cross-artist Rule W).
//   · hermetic: the shared window, same-source comparisons, a source switch,
//     absent-not-zero, no totals, the memo;
//   · clone (READ-ONLY node:sqlite; skipped when the clone is absent): the
//     figures §5.10 pins — Delia Marsh 12,991 → 12,814 (−177) and
//     24,245 → 23,715 (−530) under the shared Sep 12 base, followers
//     Mon Sep 14 → Mon Sep 21, Delia's reel 1,094 as of Sep 21 at 4 days.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const M = require('../electron/v2/read-models/workspace-read-model.js');

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const skipClone = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const NOW = '2026-09-25T15:00:00.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

// ── hermetic ────────────────────────────────────────────────────────────────

function memDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, archived_at TEXT);
    CREATE TABLE personas (id TEXT, account_id TEXT, name TEXT, is_primary INTEGER);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, username TEXT,
      persona_id TEXT, enabled INTEGER, updated_at TEXT);
    CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT,
      scraped_at TEXT, followers INTEGER, monthly_listeners INTEGER, listeners INTEGER, followers_source TEXT, payload_json TEXT);
    CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
      caption TEXT, title TEXT, url TEXT, published_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
  `);
  return db;
}
function artist(db, id, name, platforms) {
  db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)').run(id, name);
  for (const [key, base, user] of platforms) {
    db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, username, enabled, updated_at) VALUES (?,?,?,?,1,?)')
      .run(id, key, base, user || null, NOW);
  }
}
function snap(db, id, key, base, day, { f = null, ml = null, src = null, payload = {} } = {}) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers,
      monthly_listeners, listeners, followers_source, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, key, base, day, day + 'T18:00:00.000Z', f, ml, ml, src, JSON.stringify(payload));
}
const WEEKS = ['2026-07-27', '2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21'];

test('sharedWindow: the newest common day, and the newest common day at least a week before it', () => {
  const m = new Map([
    ['a', new Set(['2026-09-06', '2026-09-12', '2026-09-20'])],
    ['b', new Set(['2026-09-07', '2026-09-12', '2026-09-13', '2026-09-20'])],
  ]);
  const w = M.sharedWindow(m);
  assert.deepEqual([w.ok, w.from, w.to, w.days], [true, '2026-09-12', '2026-09-20', 8]);
  const lone = M.sharedWindow(new Map([['a', new Set(['2026-09-20'])], ['b', new Set()]]));
  assert.equal(lone.ok, false);
  assert.equal(lone.reason, 'too_little_history');
  assert.deepEqual(lone.excluded, [{ artistId: 'b', reason: 'no_readings' }], 'an artist with no readings is named, never allowed to move the window');
  assert.equal(M.sharedWindow(new Map([['a', new Set(['2026-09-01'])], ['b', new Set(['2026-09-02'])]])).reason, 'no_common_date');
});

test('loadRoster (hermetic): one shared window, same-source change, a switch row with no delta, absent never 0, no totals', () => {
  const db = memDb();
  artist(db, 'x', 'Xan', [['instagram', 'instagram', 'xan'], ['facebook', 'facebook', 'xanpage'], ['tiktok', 'tiktok', 'xantt']]);
  artist(db, 'y', 'Yara', [['instagram', 'instagram', 'yara']]);
  WEEKS.forEach((d, i) => {
    snap(db, 'x', 'instagram', 'instagram', d, { f: 1000 + i * 10, src: 'exact' });
    // Facebook switches from page likes to followers on the newest reading.
    snap(db, 'x', 'facebook', 'facebook', d, { f: i === WEEKS.length - 1 ? 900 : 500, src: i === WEEKS.length - 1 ? 'exact' : 'og_likes' });
    snap(db, 'y', 'instagram', 'instagram', d, { f: 300 + i, src: 'exact' });
  });
  // Yara has a newer reading the others do not: the window ends on the shared day.
  snap(db, 'y', 'instagram', 'instagram', '2026-09-24', { f: 399, src: 'exact' });
  // TikTok: an account with no readings at all.
  const r = M.loadRoster(db, { now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual([r.windows.followers.from, r.windows.followers.to], ['2026-09-14', '2026-09-21']);
  const x = r.artists.find((a) => a.id === 'x');
  const y = r.artists.find((a) => a.id === 'y');
  const ig = x.followers.rows.find((row) => row.key === 'instagram');
  assert.equal(ig.state, 'change');
  assert.equal(ig.change, 10);
  assert.deepEqual([ig.passport.compare.from.date, ig.passport.compare.to.date], ['2026-09-14', '2026-09-21']);
  const fb = x.followers.rows.find((row) => row.key === 'facebook');
  assert.equal(fb.state, 'switch');
  assert.equal(fb.change, null, 'no change across a source switch');
  assert.deepEqual([fb.switch.fromNoun, fb.switch.toNoun, fb.switch.inWindow], ['page likes', 'followers', true]);
  assert.ok(x.followers.narrow.includes('facebook'), 'an in-window switch keeps its row');
  assert.equal(x.followers.rows.some((row) => row.key === 'tiktok'), false, 'an account with no readings is not a row of zeros');
  assert.equal(y.newer, '2026-09-24', 'the newer reading is named, not used');
  assert.equal(y.followers.rows[0].passport.value.n, 308, "Yara's value is her Sep 21 reading");
  assert.equal(x.listeners.state, 'absent');
  assert.equal(x.listeners.reason, 'not_collected');
  assert.equal(x.listeners.passport, null, 'absent is not a 0');
  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /totalReach|"total"|reach/i, 'no total or reach field anywhere in the block');
  assert.deepEqual(x.up, { up: 1, of: 1 });
});

test('loadRoster (hermetic): Spotify shares its own dates; streams need a recorded 28-day window', () => {
  const db = memDb();
  artist(db, 'x', 'Xan', [['spotify', 'spotify', 'Xan']]);
  artist(db, 'y', 'Yara', [['spotify', 'spotify', 'Yara']]);
  snap(db, 'x', 'spotify', 'spotify', '2026-09-06', { ml: 2000, payload: { window_label: 'last_28_days', streams: 10000 } });
  snap(db, 'x', 'spotify', 'spotify', '2026-09-12', { ml: 2100, payload: { window_label: 'last_28_days', streams: 10500 } });
  snap(db, 'x', 'spotify', 'spotify', '2026-09-20', { ml: 2300, payload: { window_label: 'last_28_days', streams: 11000 } });
  snap(db, 'y', 'spotify', 'spotify', '2026-09-12', { ml: 500, payload: {} });
  snap(db, 'y', 'spotify', 'spotify', '2026-09-13', { ml: 505, payload: {} });
  snap(db, 'y', 'spotify', 'spotify', '2026-09-20', { ml: 510, payload: {} });
  const r = M.loadRoster(db, { now: NOW });
  assert.deepEqual([r.windows.spotify.from, r.windows.spotify.to], ['2026-09-12', '2026-09-20']);
  const x = r.artists.find((a) => a.id === 'x');
  const y = r.artists.find((a) => a.id === 'y');
  assert.equal(x.listeners.passport.compare.delta, 200);
  assert.equal(x.listeners.passport.metric.kind, 'monthly_listeners_28d');
  assert.equal(x.listeners.passport.compare.seriesKind, 'rolling', 'a rolling gauge is never tinted');
  assert.equal(x.streams.passport.compare.delta, 500);
  assert.equal(y.listeners.passport.metric.kind, 'monthly_listeners', 'no stored label, no 28-day claim (§10)');
  assert.equal(y.streams.state, 'absent', 'streams without a recorded window are not shown');
});

test('rosterFor: the memo returns the same object until the data changes', () => {
  const db = memDb();
  artist(db, 'x', 'Xan', [['instagram', 'instagram', 'xan']]);
  WEEKS.forEach((d, i) => snap(db, 'x', 'instagram', 'instagram', d, { f: 100 + i, src: 'exact' }));
  const a = M.rosterFor(db, { now: NOW });
  const b = M.rosterFor(db, { now: NOW });
  assert.equal(a, b, 'memoised on the data fingerprint');
  snap(db, 'x', 'instagram', 'instagram', '2026-09-22', { f: 200, src: 'exact' });
  assert.notEqual(M.rosterFor(db, { now: NOW }), a, 'a new reading invalidates the memo');
  assert.equal(M.rosterFor(null, { now: NOW }).reason, 'no_db');
});

// ── clone ───────────────────────────────────────────────────────────────────

let _clone = null;
function clone() {
  if (_clone) return _clone;
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try { _clone = M.loadRoster(db, { now: NOW }); } finally { db.close(); }
  return _clone;
}

test('clone: followers compare Mon Sep 14 → Mon Sep 21, Spotify Sep 12 → Sep 20, for both artists', { skip: skipClone }, () => {
  const r = clone();
  assert.deepEqual([r.windows.followers.from, r.windows.followers.to], ['2026-09-14', '2026-09-21']);
  assert.deepEqual([r.windows.spotify.from, r.windows.spotify.to], ['2026-09-12', '2026-09-20']);
});

test('clone: Delia Marsh 12,991 → 12,814 (−177) and 24,245 → 23,715 (−530) under the shared Sep 12 base', { skip: skipClone }, () => {
  const k = clone().artists.find((a) => a.id === DELIA);
  const l = k.listeners.passport.compare;
  const s = k.streams.passport.compare;
  assert.deepEqual([l.from.n, l.from.date, l.to.n, l.to.date, l.delta], [12991, '2026-09-12', 12814, '2026-09-20', -177]);
  assert.deepEqual([s.from.n, s.from.date, s.to.n, s.to.date, s.delta], [24245, '2026-09-12', 23715, '2026-09-20', -530]);
  const m = clone().artists.find((a) => a.id === MAX);
  assert.deepEqual([m.listeners.passport.compare.from.n, m.listeners.passport.value.n, m.listeners.passport.compare.delta], [2196, 2558, 362]);
  assert.deepEqual([m.streams.passport.compare.from.n, m.streams.passport.value.n, m.streams.passport.compare.delta], [15396, 16172, 776]);
});

test('clone: Elias Instagram +8,851 is the size flag with its posts; both Facebook accounts are switch rows; newest data named', { skip: skipClone }, () => {
  const r = clone();
  const m = r.artists.find((a) => a.id === MAX);
  const ig = m.followers.rows.find((x) => x.key === 'instagram');
  assert.equal(ig.change, 8851);
  assert.ok(ig.jump, 'the size flag');
  assert.ok(ig.jump.pct > 31 && ig.jump.pct < 32);
  assert.ok(ig.jump.usualPct < 1);
  assert.equal(ig.jump.postsBetween, 2);
  for (const key of ['facebook', 'facebook_2']) {
    const fb = m.followers.rows.find((x) => x.key === key);
    assert.equal(fb.state, 'switch');
    assert.equal(fb.switch.fromNoun, 'page likes');
    assert.ok(m.followers.narrow.includes(key), `${key} keeps a row`);
  }
  assert.equal(m.followers.narrow.length, 6);
  assert.equal(m.followers.wide.length, 10);
  assert.equal(m.followers.narrow[0], 'instagram', 'largest same-source change first');
  const k = r.artists.find((a) => a.id === DELIA);
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through Sep
  // 27); recomputed by SQL: Delia's newest daily_snapshots/scrape_runs
  // activity beyond the Sep 21 window end is now Sep 27 (was Sep 24).
  assert.equal(k.newer, '2026-09-27');
  assert.equal(m.newer, null);
});

test('clone: top post as of the window end — Delia’s reel 1,094 views at 4 days, §4.6 words; posts per platform', { skip: skipClone }, () => {
  const r = clone();
  const k = r.artists.find((a) => a.id === DELIA);
  const p = k.topPost.post;
  assert.equal(p.figure.value, 1094);
  assert.equal(p.figure.date, '2026-09-21');
  assert.equal(p.figure.ageDays, 4);
  assert.equal(p.typeWord, 'reel');
  assert.match(p.words.display, /about half of usual \(usual ≈\s?2,002 views at 4 days\)/);
  assert.deepEqual(k.postsThisWeek.perPlatform, [{ platform: 'facebook', count: 1 }, { platform: 'instagram', count: 1 }]);
  const m = r.artists.find((a) => a.id === MAX);
  assert.equal(m.topPost.post.basis, 'same_age', 'best post = the highest same-age ratio (§4.6)');
  assert.equal(m.topPost.post.figure.date, '2026-09-21');
  assert.equal(m.postsThisWeek.perPlatform.reduce((n, x) => n + x.count, 0), 7);
});
