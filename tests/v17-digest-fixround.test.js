'use strict';

// 1.7 U11a rev 1 — the critic's repros as tests.
//   F1 unusual moves past the brief's 4 cards are ranked or counted, never dropped;
//   F2 a release line names its song once and the banner keeps the figure;
//   F3 a post ratio under 10× prints one decimal;
//   F4 a store that cannot be written rests the timer until tomorrow;
//   F5 the timer across the Nov / Mar clock changes (America/Chicago).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { composeDigest, notificationOf, NOTIFY_MAX } = require('../electron/v2/read-models/digest-read-model');
const { createDigestTimer, MAX_FAILS_PER_DAY } = require('../electron/menubar/digest-timer');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-digest-fix-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ } });

const NOW = '2026-10-02T14:00:00.000Z';
const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }];
let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(BASE, `fx-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-09-01T00:00:00.000Z';
  for (const a of ARTISTS) db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(a.id, a.name, t, t);
  return db;
}
const noTasks = () => [];
const cov = [{ lane: 'team', platform: 'spotify', name: 'Spotify', grade: 'current', accounts: 1, date: '2026-09-30' }];
function brief(extra) {
  return () => ({ ok: true, week: { to: '2026-09-30' }, coverage: { all: cov }, needsYou: { pitchesWaiting: { total: 0, bands: [] } }, cards: [], ...extra });
}
function card(i, value) {
  return {
    id: `c${i}`, kind: 'streams', platform: 'spotify', rank: i, distance: 10 - i,
    kicker: { platformName: 'Spotify' }, change: { value, rounded: false },
    passport: { noun: 'plays', compare: { usual: { median: 100 } } }, door: { route: 'explore', params: {} },
  };
}
// An alsoUnusual row is _alsoRow(card): no distance, no usualLine; sentence/sub instead.
function row(i, value) {
  const c = card(i, value);
  delete c.distance;
  return { ...c, sentence: `Move ${i}`, sub: 'Usual: ≈ +100' };
}
const postRow = (i) => ({ id: `p${i}`, kind: 'post', platform: 'tiktok', rank: i, kicker: { platformName: 'TikTok' }, change: null, door: {} });

test('F1: 9 unusual moves (4 cards, 3 also, 2 more) -> 5 lines and "+4 more on Today", none dropped', () => {
  const db = freshDb();
  const loadBrief = brief({
    cards: [1, 2, 3, 4].map((i) => card(i, 1000 - i)),
    alsoUnusual: [row(5, 500), row(6, 400), postRow(7)],
    moreUnusual: 2,
    moreUnusualList: [row(8, 300), row(9, 200)],
  });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief, listOpenTasks: noTasks });
  assert.equal(vm.total, 9, 'every unusual move is counted');
  assert.equal(vm.lines.length, 5);
  assert.equal(vm.more.count, 4);
  assert.equal(vm.more.unusual, 1, 'the figureless post row is counted, not drawn');
  assert.equal(vm.more.note, '+4 more on Today');
  assert.deepEqual(vm.lines.map((l) => l.figure.value), [999, 998, 997, 996, 500], 'cards first, then the brief overflow in brief order');
  assert.equal(vm.lines[4].note, 'Usual: ≈ +100');
  assert.equal(vm.quiet, false);
  assert.match(notificationOf(vm).title, /top 5 of 9/);
  db.close();
});

test('F1: a brief with only a count past its list still counts; figureless-only is not quiet and gets a banner', () => {
  const db = freshDb();
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: brief({ alsoUnusual: [postRow(5)], moreUnusual: 3, moreUnusualList: [] }), listOpenTasks: noTasks });
  assert.equal(vm.lines.length, 0);
  assert.equal(vm.more.unusual, 4);
  assert.equal(vm.total, 4);
  assert.equal(vm.quiet, false);
  assert.equal(notificationOf(vm).body, '4 unusual moves · on Today');
  db.close();
});

test('F2: a release line names its song once; every unusual banner keeps its figure', () => {
  const db = freshDb();
  const rel = (i, title, value) => ({ ...card(i, value), kind: 'release', releaseTitle: title, passport: { noun: `plays of ${title}`, compare: { usual: { median: 10 } } } });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, {
    db, listOpenTasks: noTasks,
    loadBrief: brief({ cards: [rel(1, 'Blue Fields', 100), rel(2, 'An Extraordinarily Long Song Title That Never Ends', 12345)] }),
  });
  const [a, b] = vm.lines;
  assert.equal(a.text, '“Blue Fields” Spotify plays +100');
  assert.equal(a.figure.unit, 'plays');
  assert.equal((a.text.match(/Blue Fields/g) || []).length, 1);
  assert.equal(a.notifyText, 'Elias: “Blue Fields” +100 plays');
  assert.ok(b.notifyText.length <= NOTIFY_MAX);
  assert.ok(b.notifyText.includes('+12,345'), b.notifyText);
  assert.ok(b.notifyText.startsWith('Elias: “An Extra'), b.notifyText);
  db.close();
});

test('F2: a long noun never pushes the figure out of the banner', () => {
  const db = freshDb();
  const c = { ...card(1, 4321), passport: { noun: 'monthly listeners across every single region', compare: { usual: null } } };
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: brief({ cards: [c] }), listOpenTasks: noTasks });
  assert.ok(vm.lines[0].notifyText.includes('+4,321'), vm.lines[0].notifyText);
  db.close();
});

test('F3: a post ratio under 10× prints one decimal; from 10× a whole number', () => {
  const db = freshDb();
  const post = (i, ratio) => ({ id: `p${i}`, kind: 'post', platform: 'tiktok', rank: i, distance: 10 - i, kicker: { platformName: 'TikTok' }, post: { ratio, typeWord: 'video' }, door: {} });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: brief({ cards: [post(1, 2.4), post(2, 3.0), post(3, 12.6)] }), listOpenTasks: noTasks });
  assert.deepEqual(vm.lines.map((l) => l.text), ['TikTok video ≈ 2.4× usual', 'TikTok video ≈ 3× usual', 'TikTok video ≈ 13× usual']);
  assert.equal(vm.lines[0].figure.value, 2.4);
  db.close();
});

// ── timer ──
const VM = { ok: true, quiet: false, total: 1, windowLabel: '7 days to Sep 30', lines: [{ kind: 'show', notifyText: 'Delia: x' }], more: { count: 0, note: null } };
function harness({ clock, writer, compose } = {}) {
  let t = clock;
  let composes = 0;
  const posted = [];
  const intervals = [];
  const timer = createDigestTimer({
    loadSettings: () => ({}),
    compose: () => { composes += 1; return compose ? compose() : VM; },
    storePath: path.join(BASE, `t-${Math.random().toString(16).slice(2)}.json`),
    post: (x) => posted.push(x),
    nowMs: () => t,
    timers: { setInterval: (f) => { intervals.push(f); return 1; }, clearInterval() {} },
    writer,
  });
  return { timer, posted, intervals, set: (ms) => { t = ms; }, composes: () => composes };
}
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();

test('F4: a store that cannot be written composes once, then rests until tomorrow', () => {
  const h = harness({ clock: at(2026, 10, 2, 9, 0), writer: () => { throw new Error('EACCES'); } });
  h.timer.start();
  for (let i = 0; i < 10; i += 1) { h.set(at(2026, 10, 2, 9, i)); h.intervals[0](); }
  assert.equal(h.composes(), 1);
  assert.equal(h.posted.length, 0);
  h.timer.stop();
});

test('F4: a compose that keeps failing stops after MAX_FAILS_PER_DAY attempts that day', () => {
  const h = harness({ clock: at(2026, 10, 2, 9, 0), compose: () => { throw new Error('boom'); } });
  h.timer.start();
  for (let i = 0; i < 30; i += 1) { h.set(at(2026, 10, 2, 9, i)); h.intervals[0](); }
  assert.equal(h.composes(), MAX_FAILS_PER_DAY);
  h.timer.stop();
});

// F5: the Mac's own clock. Run in a child with TZ=America/Chicago so the clock
// changes are real (Sun Nov 1 2026 back, Sun Mar 14 2027 forward).
test('F5: DST — the Friday after each clock change still fires at 9:00 local, once', () => {
  const { execFileSync } = require('child_process');
  const script = `
    const { isDue, digestSettingsOf } = require(${JSON.stringify(path.join(__dirname, '../electron/menubar/digest-timer'))});
    const { localDay } = require(${JSON.stringify(path.join(__dirname, '../electron/menubar/digest-store'))});
    const cfg = digestSettingsOf({});
    const out = {};
    for (const [k, y, mo, d] of [['nov', 2026, 11, 6], ['mar', 2027, 3, 19], ['oct', 2026, 10, 30], ['marBefore', 2027, 3, 12]]) {
      const due = new Date(y, mo - 1, d, 9, 0).getTime();
      out[k] = { before: isDue(due - 60000, cfg), at: isDue(due, cfg), day: localDay(due), satEarly: isDue(new Date(y, mo - 1, d + 1, 0, 30).getTime(), cfg) };
    }
    // The 1 a.m. hour repeats on Nov 1: still Sunday, never due.
    out.repeat = isDue(Date.UTC(2026, 10, 1, 6, 30), cfg) || isDue(Date.UTC(2026, 10, 1, 7, 30), cfg);
    // A week-later instant computed in ms across the change lands on 8:00 or 10:00, not 9:00.
    out.hourAfterWeekMs = new Date(new Date(2026, 9, 30, 9, 0).getTime() + 7 * 86400000).getHours();
    process.stdout.write(JSON.stringify(out));
  `;
  const r = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: 'America/Chicago' } }).toString());
  for (const [k, day] of [['nov', '2026-11-06'], ['mar', '2027-03-19'], ['oct', '2026-10-30'], ['marBefore', '2027-03-12']]) {
    assert.deepEqual(r[k], { before: false, at: true, day, satEarly: false }, k);
  }
  assert.equal(r.repeat, false);
  assert.equal(r.hourAfterWeekMs, 8, 'fixed 7×24h across the fall-back lands at 8:00, so the timer must use local getters (it does)');
});
