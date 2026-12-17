'use strict';

// 1.7 U11a rev 2 — the critic's C1 findings as tests.
//   F1 the frozen VM carries what the wide panes draw (unusual tiles + 12-week
//      series, the show's tasks, the next-7-days strip, per-account usual
//      ranges), and it stays byte-identical after the data changes;
//   F2 a banner click is remembered in main until a renderer claims it
//      (digest:load { pending: true }), so a late subscriber still opens it;
//   F3 banner clipping never splits an emoji (no lone surrogate);
//   F4 the missing-reading banner keeps its date for a multi-account platform
//      and names the handles when they are known;
//   F5 store codes use the E_ style;
//   F6 compose time is measured and kept beside the send.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const ev = require('../electron/v2/write-models/events');
const { composeDigest, clipNotify, NOTIFY_MAX } = require('../electron/v2/read-models/digest-read-model');
const store = require('../electron/menubar/digest-store');
const { createDigestTimer } = require('../electron/menubar/digest-timer');
const { registerDigestHandlers, setPendingDigest, claimPendingDigest, DIGEST_PENDING_TTL_MS } = require('../electron/ipc/digest-handlers');
const { CHANNELS } = require('../electron/ipc-contract');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-digest-r2-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ } });

const NOW = '2026-10-02T14:00:00.000Z'; // Fri Oct 2, 9:00 am Central
const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }, { id: 'acc-delia', name: 'Delia Marsh' }];
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(BASE, `r2-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-09-01T00:00:00.000Z';
  for (const a of ARTISTS) db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(a.id, a.name, t, t);
  return db;
}
const noTasks = () => [];
const chip = (platform, name, grade = 'current', accounts = 1, date = '2026-09-30') => ({ lane: 'team', platform, name, grade, accounts, date });

function addDays(day, k) { return new Date(Date.parse(`${day}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10); }

// 13 weekly follower readings ending Sep 30: +10 a week, +31 eleven weeks
// back (the previous high), one empty week, then the judged +8,851.
function evidence() {
  const end = '2026-09-30';
  const pts = [];
  let v = 39000;
  for (let k = 12; k >= 1; k -= 1) {
    const day = addDays(end, -7 * k);
    if (k === 5) { v += 10; continue; } // no reading that week: a gap
    v += (k === 11 ? 31 : 10);
    pts.push({ date: day, value: v, step: 0 });
  }
  pts.push({ date: end, value: v + 8851, step: 0 });
  return { pts, base: pts[pts.length - 2], last: pts[pts.length - 1] };
}

function richBrief({ ledger = [], coverage = null } = {}) {
  const e = evidence();
  return (db, { accountId }) => ({
    ok: true,
    week: { to: '2026-09-30' },
    coverage: { all: coverage ? (coverage[accountId] || []) : [chip('instagram', 'Instagram'), chip('spotify', 'Spotify')] },
    needsYou: { pitchesWaiting: { total: 0, bands: [] } },
    ledger,
    cards: accountId !== 'acc-mel' ? [] : [{
      id: 'c1', kind: 'audience', family: 'audience', platform: 'instagram', distance: 9,
      kicker: { platformName: 'Instagram', account: '@eliasthornepiano' },
      change: { value: 8851, rounded: false },
      readings: { base: { date: e.base.date, value: e.base.value, step: 0 }, new: { date: e.last.date, value: e.last.value, step: 0 }, days: 7 },
      evidence: { points: e.pts },
      passport: { noun: 'followers', compare: { usual: { median: 18, lo: 9, hi: 27 }, to: { n: e.last.value, date: e.last.date } } },
      door: { route: 'explore', params: {} }, usualLine: 'Usual: ≈ +18 a week',
    }],
  });
}

// ── F1 ──────────────────────────────────────────────────────────────────────

test('F1: an unusual line carries its tiles and the 12-week series, frozen; a gap stays null', () => {
  const db = freshDb();
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief(), listOpenTasks: noTasks });
  const line = vm.lines.find((l) => l.kind === 'unusual');
  assert.ok(line && line.detail, 'unusual detail present');
  const d = line.detail;
  assert.deepEqual(d.change, { value: 8851, rounded: false, unit: 'followers', text: '+8,851', from: evidence().base.date, to: '2026-09-30', days: 7 });
  assert.equal(d.usual.median, 18);
  assert.equal(d.usual.text, '≈ +18');
  assert.deepEqual(d.usualBand, { lo: 9, hi: 27, median: 18, basis: 'past_weeks_range' });
  assert.equal(d.series12.length, 12);
  assert.equal(d.series12[11].value, 8851, 'the tall bar is the judged change, never a different number');
  assert.equal(d.series12[11].weekTo, '2026-09-30');
  assert.ok(d.series12.some((w) => w.value === null), 'a week with no reading is null, never 0');
  assert.ok(!d.series12.some((w) => w.value === 0));
  assert.equal(d.prevHigh.value, 31);
  assert.equal(d.prevHigh.weeksAgo, 11);
  assert.equal(d.prevHigh.text, '+31');
  assert.equal(d.total.value, evidence().last.value);
  assert.equal(d.total.unit, 'followers');
  db.close();
});

test('F1: a show line carries its read-only tasks; the root carries the next 7 days', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'K', venue: 'Knuckleheads', city: 'Kansas City', localStart: '2026-10-03T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  ev.createEvent({ accountId: 'acc-mel', type: 'campaign', title: 'Fall push', localStart: '2026-10-05T10:00', tz: 'America/Chicago' }, { db, now: NOW });
  db.prepare("INSERT INTO releases (id, account_id, title, release_date, canonical_key, created_at, updated_at) VALUES ('rel-1', 'acc-mel', 'Pantomime', '2026-10-06', 'pantomime', ?, ?)").run(NOW, NOW);
  const taskCalls = [];
  const listEventTasks = (id) => { taskCalls.push(id); return [{ noteId: 'n1', body: 'Send stage plot', due: '2026-10-01', done: true }, { noteId: 'n2', body: 'Confirm load-in 🎹', due: '2026-10-03', done: false }]; };
  const delia = [{ noteId: 'n2', accountId: 'acc-delia', body: 'Confirm load-in', due: '2026-10-03', eventId: 'x', eventTitle: 'K' }, { noteId: 'n3', accountId: 'acc-delia', body: 'Later', due: '2026-10-03' }];
  const listOpenTasks = ({ accountId }) => (accountId === 'acc-delia' ? delia : (accountId ? [] : delia));
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief(), listOpenTasks, listEventTasks });
  const show = vm.lines.find((l) => l.kind === 'show');
  assert.ok(show.detail, 'event detail present');
  assert.equal(show.detail.venue, 'Knuckleheads');
  assert.equal(show.detail.day, '2026-10-03');
  assert.deepEqual(show.detail.tasks.map((t) => [t.body, t.due, t.done]), [['Send stage plot', '2026-10-01', true], ['Confirm load-in 🎹', '2026-10-03', false]]);
  assert.equal(taskCalls.length, 1);
  assert.equal(vm.week7.length, 7);
  assert.equal(vm.week7[0].day, '2026-10-02');
  assert.equal(vm.week7[6].day, '2026-10-08');
  const sat = vm.week7.find((x) => x.day === '2026-10-03');
  assert.deepEqual(sat.eventKinds, ['show']);
  assert.equal(sat.due, 2);
  const mon = vm.week7.find((x) => x.day === '2026-10-05');
  assert.deepEqual(mon.eventKinds, ['campaign'], 'a campaign is on the strip (it blocks quiet too)');
  const tue = vm.week7.find((x) => x.day === '2026-10-06');
  assert.deepEqual(tue.releaseTitles, ['Pantomime']);
  assert.equal(vm.week7[0].due, 0, 'tasks were read: 0 is a true count here');
  db.close();
});

test('F1: tasks that cannot be read leave due and tasks null, never 0 or []', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'K', venue: 'V', localStart: '2026-10-03T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  const boom = () => { throw new Error('no such table'); };
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief(), listOpenTasks: boom, listEventTasks: boom });
  assert.equal(vm.lines.find((l) => l.kind === 'show').detail.tasks, null);
  assert.ok(vm.week7.every((x) => x.due === null));
  // The real task read path (no stub) answers a list on a migrated DB.
  const vm2 = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief(), listOpenTasks: noTasks });
  assert.deepEqual(vm2.lines.find((l) => l.kind === 'show').detail.tasks, []);
  db.close();
});

test('F1: coverage carries one row per account with its usual range; small accounts keep null figures', () => {
  const db = freshDb();
  const ledger = [
    { key: 'spotify_ml', kind: 'gauge', platform: 'spotify', accountKey: null, passport: { compare: {} } },
    {
      key: 'social:instagram', kind: 'level', platform: 'instagram', accountKey: 'instagram', label: 'Instagram followers · @eliasthornepiano', asOf: '2026-09-30',
      spark: [{ value: 100 }, { value: 110 }, { value: null }, { value: 140 }, { value: 120 }],
      passport: { whose: { handle: '@eliasthornepiano' }, exact: { mark: null }, compare: { delta: 12, days: 7, perWeek: 12, unusual: false, usual: { median: 10, lo: 4, hi: 16, k: 8 } } },
    },
    { key: 'footer:small', kind: 'footer', small: [{ platformKey: 'instagram_mrsynthman', label: 'Instagram followers · @mrsynthman', latest: 800 }] },
  ];
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief({ ledger }), listOpenTasks: noTasks });
  const max = vm.coverage.byArtist.find((a) => a.artistId === 'acc-mel');
  assert.equal(max.accounts.length, 2, 'artist-level gauges are not accounts');
  assert.deepEqual(
    { ...max.accounts[0] },
    { platform: 'instagram', handle: '@eliasthornepiano', label: 'Instagram followers · @eliasthornepiano', judged: false, usualReason: null, usualLow: 4, usualHigh: 16, bandWidened: false, mid: 10, perWeek: 12, last7: 12, days: 7, rounded: false, weekRangeLow: 4, weekRangeHigh: 16, k: 8, weekLow: -20, weekHigh: 12, asOf: '2026-09-30', small: false },
  );
  assert.equal(max.accounts[1].platform, 'instagram');
  assert.equal(max.accounts[1].small, true);
  assert.equal(max.accounts[1].last7, null);
  assert.equal(max.accounts[1].usualLow, null);
  db.close();
});

test('F1: a past digest is byte-identical, detail included, after the data changes', () => {
  const db = freshDb();
  const file = path.join(BASE, `store-${n}.json`);
  ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'K', venue: 'Knuckleheads', localStart: '2026-10-03T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  let tasks = [{ noteId: 'n1', body: 'Send stage plot', due: '2026-10-01', done: false }];
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief(), listOpenTasks: noTasks, listEventTasks: () => tasks });
  const rec = store.saveDigest(file, vm, { nowMs: Date.parse(NOW) });
  const before = JSON.stringify(store.loadDigest(file, rec.digestId));
  const stored = store.loadDigest(file, rec.digestId);
  assert.ok(stored.week7 && stored.week7.length === 7);
  assert.ok(stored.lines.find((l) => l.kind === 'unusual').detail.series12);
  assert.equal(stored.lines.find((l) => l.kind === 'show').detail.tasks[0].done, false);
  // Everything moves on: the task is done, the venue renamed, the VM mutated.
  tasks = [{ noteId: 'n1', body: 'Send stage plot', due: '2026-10-01', done: true }];
  db.prepare("UPDATE events SET venue = 'Renamed'").run();
  vm.lines[0].detail.series12[0].value = 999;
  vm.week7.length = 0;
  assert.equal(JSON.stringify(store.loadDigest(file, rec.digestId)), before);
  db.close();
});

// ── F2 ──────────────────────────────────────────────────────────────────────

function fakeIpc() {
  const h = {};
  return { h, ipcMain: { handle: (c, f) => { h[c] = f; } } };
}

test('F2: a clicked digest is claimed once by digest:load { pending }, expires, and loading its id consumes it', async () => {
  const { h, ipcMain } = fakeIpc();
  const file = path.join(BASE, 'pending.json');
  let clock = Date.parse(NOW);
  registerDigestHandlers({ ipcMain, CHANNELS, validateSender: (e) => { if (!e || !e.ok) throw new Error('blocked'); }, deps: { storePath: file, nowMs: () => clock } });
  const ok = { ok: true };
  const a = store.saveDigest(file, { ok: true, quiet: true, total: 0, lines: [] }, { nowMs: clock });
  const b = store.saveDigest(file, { ok: true, quiet: false, total: 1, lines: [{ kind: 'tasks', text: 't', notifyText: 'Delia: t' }] }, { nowMs: clock + 1 });
  assert.equal((await h[CHANNELS.DIGEST.LOAD](ok, { pending: true })).code, 'E_NONE', 'nothing clicked yet');
  assert.equal((await h[CHANNELS.DIGEST.LOAD]({ ok: false }, { pending: true })).code, 'E_SENDER');
  setPendingDigest(a.digestId, clock);
  const got = await h[CHANNELS.DIGEST.LOAD](ok, { pending: true });
  assert.equal(got.digestId, a.digestId, 'the clicked digest, not the latest');
  assert.equal((await h[CHANNELS.DIGEST.LOAD](ok, { pending: true })).code, 'E_NONE', 'claimed once');
  // Expiry.
  setPendingDigest(b.digestId, clock);
  clock += DIGEST_PENDING_TTL_MS + 1;
  assert.equal((await h[CHANNELS.DIGEST.LOAD](ok, { pending: true })).code, 'E_NONE', 'a stale click does not reopen');
  // The digest:open subscriber loading by id consumes the pending one.
  setPendingDigest(b.digestId, clock);
  assert.equal((await h[CHANNELS.DIGEST.LOAD](ok, { digestId: b.digestId })).digestId, b.digestId);
  assert.equal(claimPendingDigest(clock), null);
  assert.equal(setPendingDigest('../x'), false);
});

test('F2: the menu bar records the clicked digest as pending before any delivery', () => {
  const { createMenuBar } = require('../electron/menubar');
  const win = { isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {}, webContents: { isLoading: () => true, send() {}, executeJavaScript: async () => null, once() {} } };
  const bar = createMenuBar({
    electron: { Tray: class {}, Notification: class { static isSupported() { return false; } }, Menu: { buildFromTemplate: (t) => t }, nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) }, app: { on() {}, removeListener() {}, focus() {} }, BrowserWindow: { getFocusedWindow: () => null } },
    getMainWindow: () => win, openWindow: () => win, userDataDir: BASE, loadSettings: () => ({}), log: { info() {}, warn() {}, debug() {} },
    timers: { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {} },
    readers: { listArtists: () => [], headline: () => ({}), loadFindings: () => ({}), signature: () => null },
  });
  claimPendingDigest();
  bar.openArtistAt({ route: 'today', digestId: 'dg-20261002-abcdef' });
  assert.equal(claimPendingDigest(), 'dg-20261002-abcdef', 'held in main while the window is still loading');
  bar.stop();
});

// ── F3 ──────────────────────────────────────────────────────────────────────

test('F3: clipping never splits an emoji (the critic repro and the soon banners)', () => {
  const s = clipNotify(`Elias: ${'x'.repeat(41)}🎹🎹 more words`);
  assert.ok(s.length <= NOTIFY_MAX);
  assert.ok(!LONE.test(s), `no lone surrogate in ${JSON.stringify(s)}`);
  for (let k = 30; k < 50; k += 1) {
    const t = clipNotify(`${'y'.repeat(k)}👩‍👩‍👧🇺🇸🎹 tail`);
    assert.ok(t.length <= NOTIFY_MAX && !LONE.test(t), `k=${k}: ${JSON.stringify(t)}`);
  }
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-mel', type: 'press', title: `${'Long interview title '.repeat(1)}🎙️🎙️🎙️🎙️🎙️🎙️🎙️🎙️🎙️🎙️`, localStart: '2026-10-04T10:00', tz: 'America/Chicago' }, { db, now: NOW });
  db.prepare("INSERT INTO releases (id, account_id, title, release_date, canonical_key, created_at, updated_at) VALUES ('rel-e', 'acc-mel', ?, '2026-10-06', 'pantomime-e', ?, ?)").run(`Pantomime ${'🎹'.repeat(20)}`, NOW, NOW);
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: richBrief({ coverage: { 'acc-mel': [chip('spotify', 'Spotify')], 'acc-delia': [chip('spotify', 'Spotify')] } }), listOpenTasks: noTasks });
  for (const l of vm.lines) {
    assert.ok(l.notifyText.length <= NOTIFY_MAX, l.notifyText);
    assert.ok(!LONE.test(l.notifyText), `lone surrogate in ${JSON.stringify(l.notifyText)}`);
  }
  assert.match(vm.lines.find((l) => l.kind === 'press').notifyText, / · Sun, Oct 4$/);
  assert.match(vm.lines.find((l) => l.kind === 'release').notifyText, / out Tue, Oct 6$/);
  db.close();
});

// ── F4 ──────────────────────────────────────────────────────────────────────

test('F4: a multi-account missing banner keeps "since <day>"; handles named only when they match the count', () => {
  const db = freshDb();
  const coverage = { 'acc-mel': [chip('instagram', 'Instagram', 'missing', 2, '2026-09-03'), chip('spotify', 'Spotify')], 'acc-delia': [chip('instagram', 'Instagram', 'missing', 2, '2026-09-03')] };
  const social = (h) => ({ key: `social:${h}`, kind: 'level', platform: 'instagram', accountKey: `instagram_${h}`, label: h, passport: { whose: { handle: h }, compare: {} } });
  const ledger = [social('@eliasthornepiano'), social('@mrsynthman')];
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, {
    db,
    loadBrief: (d, o) => ({ ...richBrief({ coverage })(d, o), cards: [], ledger: o.accountId === 'acc-mel' ? ledger : [] }),
    listOpenTasks: noTasks,
  });
  const max = vm.lines.find((l) => l.kind === 'missing' && l.artistId === 'acc-mel');
  const kit = vm.lines.find((l) => l.kind === 'missing' && l.artistId === 'acc-delia');
  assert.equal(kit.notifyText, 'Delia: No Instagram since Sep 3 · 2 accts');
  assert.equal(kit.account.handles, null, 'no handles known: the count alone');
  assert.match(kit.text, /No Instagram \(2 accounts\) reading since Sep 3/);
  assert.equal(max.notifyText, 'Elias: No Instagram since Sep 3 · 2 accts');
  assert.deepEqual(max.account.handles, ['@eliasthornepiano', '@mrsynthman']);
  assert.equal(max.text, 'No Instagram (@eliasthornepiano, @mrsynthman) reading since Sep 3');
  db.close();
});

// ── F5 / F6 / list ──────────────────────────────────────────────────────────

test('F5: store codes use the E_ style; digest:list carries each digest\'s lines as sent', () => {
  const file = path.join(BASE, 'codes.json');
  assert.equal(store.loadDigest(file).code, 'E_NONE');
  const rec = store.saveDigest(file, { ok: true, windowLabel: '7 days to Sep 30', total: 7, lines: [{ kind: 'unusual', section: 'unusual', artistName: 'Elias Thorne', text: 'Instagram followers +8,851', notifyText: 'Elias: Instagram +8,851 followers', detail: { big: true } }] }, { nowMs: Date.parse(NOW) });
  assert.equal(store.loadDigest(file, 'dg-20990101-000000').code, 'E_NOT_FOUND');
  assert.equal(store.markSeen(file, 'dg-20990101-000000', 0).code, 'E_NOT_FOUND');
  const [row] = store.listDigests(file);
  assert.equal(row.digestId, rec.digestId);
  assert.equal(row.count, 7);
  assert.equal(row.windowLabel, '7 days to Sep 30');
  assert.deepEqual(row.lines, [{ kind: 'unusual', section: 'unusual', artistName: 'Elias Thorne', text: 'Instagram followers +8,851', notifyText: 'Elias: Instagram +8,851 followers' }]);
});

test('F6: the compose time is measured and kept with the send', async () => {
  const file = path.join(BASE, 'timing.json');
  const logs = [];
  const t = createDigestTimer({
    loadSettings: () => ({}), storePath: file, post: () => {}, nowMs: () => new Date(2026, 9, 2, 9, 30).getTime(),
    timers: { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {} },
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    compose: () => ({ ok: true, quiet: true, total: 0, lines: [], windowLabel: '7 days to Sep 30', more: { count: 0 } }),
  });
  const r = await t.check('test');
  assert.equal(r.posted, true);
  assert.equal(typeof r.composeMs, 'number');
  assert.ok(r.composeMs >= 0);
  assert.ok(logs.some((m) => /compose [\d.]+ ms/.test(String(m))), 'the sent line names the compose time');
});
