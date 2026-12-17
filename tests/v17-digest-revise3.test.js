'use strict';

// 1.7 U11a rev 3 — the critic's C2 findings as tests.
//   F1 the quiet sheet's frozen per-account "usual" band is the judge's: it is
//      set only when the judge called the week usual, it always holds that
//      week's dot, and too little history freezes no band at all;
//   F2 series12's last bar says how many days it spans;
//   F3 week7's per-day "due" counts org-wide tasks and is null when the read
//      failed or may be cut off (never a partial count shown as a true one).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const U = require('../electron/v2/read-models/presentation/usual');
const { composeDigest } = require('../electron/v2/read-models/digest-read-model');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-digest-r3-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ } });

const NOW = '2026-10-02T14:00:00.000Z'; // Fri Oct 2, 9:00 am Central
const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }, { id: 'acc-delia', name: 'Delia Marsh' }];
let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(BASE, `r3-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-09-01T00:00:00.000Z';
  for (const a of ARTISTS) db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(a.id, a.name, t, t);
  return db;
}
const noTasks = () => [];
const addDays = (day, k) => new Date(Date.parse(`${day}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10);
const END = '2026-09-30';

// The critic's repro 1: nine weekly hops 12..24 (and 19), then +30. The judge
// (median ± MAD) calls +30 usual, but +30 is above the past weeks' max (24).
function repro1Points() {
  let v = 1000;
  const pts = [{ date: addDays(END, -70), value: v }];
  [10, 12, 14, 16, 18, 20, 22, 24, 19].forEach((h, i) => { v += h; pts.push({ date: addDays(END, -70 + 7 * (i + 1)), value: v }); });
  pts.push({ date: END, value: v + 30 });
  return pts;
}
// The critic's repro 2: three weekly readings, too little history to judge.
function repro2Points() {
  return [{ date: addDays(END, -14), value: 100 }, { date: addDays(END, -7), value: 110 }, { date: END, value: 115 }];
}

function ledgerRow(handle, points) {
  return {
    key: `social:instagram:${handle}`, kind: 'level', platform: 'instagram', accountKey: 'instagram', label: `Instagram followers · ${handle}`, asOf: END,
    spark: points.slice(-5).map((p) => ({ value: p.value })),
    passport: { whose: { handle }, exact: { mark: null }, compare: U.comparePassport(points, { kind: 'level' }) },
  };
}

function quietBrief(ledger) {
  return (db, { accountId }) => ({
    ok: true,
    week: { to: END },
    coverage: { all: [{ lane: 'team', platform: 'instagram', name: 'Instagram', grade: 'current', accounts: 1, date: END }] },
    needsYou: { pitchesWaiting: { total: 0, bands: [] } },
    ledger: accountId === 'acc-mel' ? ledger : [],
    cards: [],
  });
}

// ── F1 ──────────────────────────────────────────────────────────────────────

test('C2-F1 repro 1: a week the judge calls usual but above the past max freezes a band that holds its dot', () => {
  const pts = repro1Points();
  const cp = U.comparePassport(pts, { kind: 'level' });
  assert.equal(cp.unusual, false, 'precondition: the judge calls +30 usual');
  assert.ok(cp.delta > cp.usual.hi, 'precondition: +30 is above the raw past-weeks max');
  const db = freshDb();
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief([ledgerRow('@eliasthornepiano', pts)]), listOpenTasks: noTasks });
  assert.equal(vm.quiet, true);
  const row = vm.coverage.byArtist.find((a) => a.artistId === 'acc-mel').accounts[0];
  assert.equal(row.judged, false);
  assert.equal(row.usualReason, null);
  assert.equal(row.perWeek, 30);
  assert.ok(row.usualLow <= row.perWeek && row.perWeek <= row.usualHigh, 'the dot sits inside the frozen usual band');
  assert.equal(row.usualHigh, 30);
  assert.equal(row.bandWidened, true);
  assert.equal(row.weekRangeLow, 12, 'the raw range is kept, under its own name');
  assert.equal(row.weekRangeHigh, 24);
  assert.equal(row.mid, cp.usual.median);
  db.close();
});

test('C2-F1 repro 2: too little history freezes no band, no middle, and says why', () => {
  const pts = repro2Points();
  const cp = U.comparePassport(pts, { kind: 'level' });
  assert.equal(cp.unusual, null, 'precondition: not judged');
  const db = freshDb();
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief([ledgerRow('@eliasthornepiano', pts)]), listOpenTasks: noTasks });
  const row = vm.coverage.byArtist.find((a) => a.artistId === 'acc-mel').accounts[0];
  assert.equal(row.judged, null);
  assert.equal(row.usualReason, 'too_little_history');
  assert.equal(row.usualLow, null);
  assert.equal(row.usualHigh, null);
  assert.equal(row.mid, null);
  assert.equal(row.last7, 5, 'the change itself is still a real reading');
  db.close();
});

test('C2-F1: an unusual week (judged true) never freezes a shaded usual band', () => {
  const pts = repro1Points();
  pts[pts.length - 1] = { date: END, value: pts[pts.length - 2].value + 400 };
  const cp = U.comparePassport(pts, { kind: 'level' });
  assert.equal(cp.unusual, true, 'precondition: +400 is unusual');
  const db = freshDb();
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief([ledgerRow('@eliasthornepiano', pts)]), listOpenTasks: noTasks });
  const row = vm.coverage.byArtist.find((a) => a.artistId === 'acc-mel').accounts[0];
  assert.equal(row.judged, true);
  assert.equal(row.usualLow, null);
  assert.equal(row.usualHigh, null);
  assert.equal(row.weekRangeHigh, 24);
  db.close();
});

// ── F2 ──────────────────────────────────────────────────────────────────────

function unusualBrief(days) {
  return (db, { accountId }) => {
    const pts = [];
    let v = 39000;
    for (let k = 12; k >= 1; k -= 1) { v += 10; pts.push({ date: addDays(END, -7 * k - (days - 7)), value: v, step: 0 }); }
    pts.push({ date: END, value: v + 8851, step: 0 });
    const base = pts[pts.length - 2];
    const last = pts[pts.length - 1];
    return {
      ok: true,
      week: { to: END },
      coverage: { all: [] },
      needsYou: { pitchesWaiting: { total: 0, bands: [] } },
      ledger: [],
      cards: accountId !== 'acc-mel' ? [] : [{
        id: 'c1', kind: 'audience', family: 'audience', platform: 'instagram', distance: 9,
        kicker: { platformName: 'Instagram', account: '@eliasthornepiano' },
        change: { value: 8851, rounded: false },
        readings: { base: { date: base.date, value: base.value, step: 0 }, new: { date: last.date, value: last.value, step: 0 }, days },
        evidence: { points: pts },
        passport: { noun: 'followers', compare: { usual: { median: 10, lo: 10, hi: 10 }, to: { n: last.value, date: last.date } } },
        door: { route: 'explore', params: {} }, usualLine: 'Usual: ≈ +10 a week',
      }],
    };
  };
}

test('C2-F2: the last series12 bar carries its span; a 14-day change is marked over', () => {
  const db = freshDb();
  const vm14 = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: unusualBrief(14), listOpenTasks: noTasks });
  const d14 = vm14.lines.find((l) => l.kind === 'unusual').detail;
  assert.equal(d14.series12[11].days, 14);
  assert.equal(d14.series12[11].over, true);
  assert.equal(d14.change.days, 14);
  const vm7 = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: unusualBrief(7), listOpenTasks: noTasks });
  const d7 = vm7.lines.find((l) => l.kind === 'unusual').detail;
  assert.equal(d7.series12[11].days, 7);
  assert.equal(d7.series12[11].over, false);
  db.close();
});

// ── F3 ──────────────────────────────────────────────────────────────────────

test('C2-F3: week7 due counts org-wide tasks, skips other artists, and is null on a failed or cut-off read', () => {
  const db = freshDb();
  const orgWide = [
    { noteId: 't1', accountId: null, body: 'Team: book van', due: '2026-10-03' },
    { noteId: 't2', accountId: 'acc-delia', body: 'Confirm load-in', due: '2026-10-03' },
    { noteId: 't3', accountId: 'acc-elsewhere', body: 'Not in this digest', due: '2026-10-03' },
  ];
  const listOpenTasks = ({ accountId }) => (accountId ? orgWide.filter((t) => t.accountId === accountId) : orgWide);
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief([]), listOpenTasks });
  assert.equal(vm.week7.find((x) => x.day === '2026-10-03').due, 2, 'the Team task and Delia’s count; another org’s artist does not');
  assert.equal(vm.week7[0].due, 0);

  // One artist's read failing leaves the per-artist lines alone; the strip's
  // own read failing makes every day null.
  const stripFails = ({ accountId }) => { if (!accountId) throw new Error('boom'); return []; };
  const vm2 = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief([]), listOpenTasks: stripFails });
  assert.ok(vm2.week7.every((x) => x.due === null));

  // A read that hits the limit may be cut off: null, never a partial count.
  const full = Array.from({ length: 2000 }, (_, i) => ({ noteId: `x${i}`, accountId: null, body: 'x', due: '2026-10-04' }));
  const vm3 = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief([]), listOpenTasks: ({ accountId }) => (accountId ? [] : full) });
  assert.ok(vm3.week7.every((x) => x.due === null));
  db.close();
});
