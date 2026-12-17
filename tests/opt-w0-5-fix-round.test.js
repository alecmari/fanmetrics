'use strict';

// ---------------------------------------------------------------------------
// optimize-16 wave 0 · unit 0.5 — FIX ROUND (2026-09-25). One test per issue
// the verifier raised:
//   1. YouTube Music precision depends on the level: the nearest 100 from
//      1,000, the nearest 1,000 from 10,000 (clone: 912 of 912 YTM rows
//      ≥ 10,000 are multiples of 1,000, all Delia Marsh's — I Missed It holds
//      15,000 Jun 8 → 16,000 Jul 22; The Slow Goodbye 34,000 → 35,000 Aug 26).
//   2. The Digest's "since you last looked" stamp moves only on the explicit
//      seen event (repair round r5, 2026-09-25 optimize-16 w0r; the w0 fix
//      round moved it on every fresh roster read, automatic reloads included).
//   3. Rounding steps are not crossings: out of the Digest and Milestones.
//   4. The findings VM agrees with itself: presentedTier / counts / bell.
//   5. A covered capture lane names the continuing basis (rolling window).
//   6. The menu bar fallback reads count terms as whole units.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const P = require('../electron/v2/read-models/presentation/findings');
const { loadFindings } = require('../electron/v2/read-models/findings-read-model');
const fmt = require('../electron/menubar/format');
const {
  freshDb, seedCaptures, seedAwaiting, AWAIT_TITLE, rec, tup, publish, staleCrossing, LADDER_EV, RISE_EV, M, ACCT,
} = require('./helpers/opt-w0-5-fixture');

const ADAPTER_URL = pathToFileURL(
  path.join(__dirname, '..', 'renderer', 'social', 'adapters', 'findings-adapter.js'),
).href;

function memoryStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };
  return store;
}

// Delia Marsh's REAL YouTube Music readings (clone, api source): I Missed It
// sits on 15,000 from Jun 8 and reads 16,000 from Jul 22; The Slow Goodbye
// reads 34,000 until Aug 26, then 35,000.
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
function deliaCtx(clock) {
  const pts = [];
  const add = (id, title, day, streams) => pts.push({
    release_id: id, title, platform_key: 'youtubemusic', day, streams, source: 'api', period: null,
  });
  for (const d of ['2026-06-08', '2026-06-22', '2026-07-01', '2026-07-08', '2026-07-15']) add('r-imy', 'I Missed It', d, 15000);
  for (const d of ['2026-07-22', '2026-08-05', '2026-08-26']) add('r-imy', 'I Missed It', d, 16000);
  for (const d of ['2026-06-12', '2026-07-08', '2026-07-22', '2026-08-15']) add('r-tsg', 'The Slow Goodbye', d, 34000);
  for (const d of ['2026-08-26', '2026-09-08']) add('r-tsg', 'The Slow Goodbye', d, 35000);
  return P.buildContext({ clock, points: pts });
}
/** Delia's context as it stood on `day`: readings after it are not known yet. */
function deliaCtxThrough(day) {
  const full = deliaCtx(day);
  for (const s of full.series.values()) s.points = s.points.filter((p) => p.day <= day);
  return full;
}
function deliaRow(fp, detectorId, entity, start, end, evidence, qualifier) {
  return {
    identityFp: fp, tier: 'notify', status: 'active', window: { start, end }, evidence,
    address: {
      detectorId, entity, platform: 'youtubemusic', metric: 'streams:youtubemusic', direction: 'up',
      qualifier: qualifier || '',
    },
  };
}

// ── 1 · precision by level ──────────────────────────────────────────────────

test('PRECISION BANDS: the step is 100 from 1,000 and 1,000 from 10,000; below 1,000 is exact', () => {
  assert.equal(P.stepAt('youtubemusic', 999n), null);
  assert.equal(P.stepAt('youtubemusic', 1000n), 100n);
  assert.equal(P.stepAt('youtubemusic', 9999n), 100n);
  assert.equal(P.stepAt('youtubemusic', 10000n), 1000n);
  assert.equal(P.stepAt('youtubemusic', 35000n), 1000n);
  assert.equal(P.stepAt('youtube', 16000n), 1000n);
  assert.equal(P.stepAt('spotify', 16000n), null, 'Spotify counts are exact');
  assert.equal(P.stepAt('youtubemusic', null), null, 'no level, no claim');
});

test('PRECISION: Delia\'s I Missed It 15,000 → 16,000 is one 1,000 rounding step, never a seated rise', () => {
  // The verifier's repro: weekly 500 against a usual 50 on a series that only
  // moves in 1,000s. Before: seated `notify`, "an extra 45% …".
  // Decided as of Jul 24 (two days after the step), so the 30-day rule —
  // tested elsewhere — does not answer first.
  const ctx = deliaCtx('2026-07-24');
  const row = deliaRow('fp-imy', 'cusum-quiet-gainer', 'I Missed It', '2026-07-08', '2026-07-22', RISE_EV(500, 50));
  const [d] = P.planLane([row], { ctx, generation: 58, entityOf: () => 'I Missed It' });
  assert.equal(d.presentedTier, 'log');
  assert.equal(d.laneReason, 'rounding-step');
  assert.equal(d.assessment.round.stepUnits, 1000n);
  const pres = P.presentationOf(row, d, ctx);
  assert.equal(pres.bell, false);
  assert.deepEqual(pres.rounded, { stepUnits: 1000 });
});

test('PRECISION: a rise larger than one 1,000 step on a ≥ 10,000 series is still a rise', () => {
  const ctx = deliaCtx('2026-09-24');
  const row = deliaRow('fp-imy', 'cusum-quiet-gainer', 'I Missed It', '2026-07-08', '2026-07-22', RISE_EV(2500, 50));
  assert.equal(P.rounding(P.flatten(row), ctx), null);
});

test('PRECISION: a crossing that lands on its rung above 10,000 prints the 1,000 step', () => {
  // The Slow Goodbye reads 35,000 on Aug 26: a 35,000 rung reached "about".
  // 2026-09-25 optimize-16 w0r: decided as of Aug 26, BEFORE the Sep 8
  // reading (35,000 again) confirms the rung — until then it awaits
  // confirmation. The confirmed case is the next test.
  const ctx = deliaCtxThrough('2026-08-26');
  const row = deliaRow('fp-tsg', 'milestone-ladder', 'The Slow Goodbye', '2026-08-15', '2026-08-26',
    LADDER_EV(35000, 34000, 35000), M(35000));
  const [d] = P.planLane([row], { ctx, generation: 58, entityOf: () => 'The Slow Goodbye' });
  assert.equal(d.presentedTier, 'badge');
  assert.equal(d.laneReason, 'rounding-step');
  const pres = P.presentationOf(row, d, ctx);
  assert.equal(pres.headline,
    '“The Slow Goodbye” reached about 35,000 streams on YouTube Music, which rounds to the nearest 1,000; '
    + 'awaiting confirmation from a later reading');
  assert.ok(!/nearest 100\b/.test(pres.sentence), 'never the 100 step above 10,000');
});

// 2026-09-25 optimize-16 w0r fix round: this test pinned "the Sep 8 reading
// (35,000 again) confirms the rung". An EQUAL rounded reading cannot: a
// rounded 35,000 may be 34,500. The rung stays awaiting until a reading a full
// 1,000 step past it (36,000) arrives.
test('PRECISION: a repeated 35,000 does NOT confirm The Slow Goodbye\'s 35,000 rung; 36,000 does', () => {
  const ctx = deliaCtx('2026-09-24');
  const row = deliaRow('fp-tsg', 'milestone-ladder', 'The Slow Goodbye', '2026-08-15', '2026-08-26',
    LADDER_EV(35000, 34000, 35000), M(35000));
  const [d] = P.planLane([row], { ctx, generation: 58, entityOf: () => 'The Slow Goodbye' });
  assert.equal(d.laneReason, 'rounding-step');
  assert.equal(d.presentedTier, 'badge');
  const pres = P.presentationOf(row, d, ctx);
  assert.deepEqual(pres.confirmation, { state: 'awaiting', stepUnits: 1000, day: null, valueUnits: null });
  assert.match(pres.headline, /reached about 35,000 streams on YouTube Music, which rounds to the nearest 1,000; awaiting confirmation/);

  // A later 36,000 clears the rung by a full step: confirmed, dated and named.
  const ctx2 = deliaCtx('2026-09-24');
  ctx2.series.get([...ctx2.series.keys()].find((k) => /The Slow Goodbye/.test(k)))
    .points.push({ day: '2026-09-20', value: 36000n, source: 'api' });
  const [d2] = P.planLane([row], { ctx: ctx2, generation: 58, entityOf: () => 'The Slow Goodbye' });
  assert.equal(d2.laneReason, null);
  const pres2 = P.presentationOf(row, d2, ctx2);
  assert.deepEqual(pres2.confirmation, { state: 'confirmed', stepUnits: 1000, day: '2026-09-20', valueUnits: 36000 });
  assert.equal(pres2.headline, '“The Slow Goodbye” crossed 35,000 streams on YouTube Music, confirmed by the Sep 20 reading of 36,000');
});

test('PRECISION: 9,900 → 10,000 reads on the 1,000 band; 1,000–9,999 keeps the 100 step', () => {
  const f10k = P.flatten(deliaRow('a', 'milestone-ladder', 'X', '2026-08-01', '2026-08-02', LADDER_EV(10000, 9900, 10000), M(10000)));
  assert.deepEqual(P.rounding(f10k, null), { stepUnits: 1000n });
  const f5k = P.flatten(deliaRow('b', 'milestone-ladder', 'X', '2026-08-01', '2026-08-02', LADDER_EV(5000, 4900, 5000), M(5000)));
  assert.deepEqual(P.rounding(f5k, null), { stepUnits: 100n });
  const f5k1 = P.flatten(deliaRow('c', 'milestone-ladder', 'X', '2026-08-01', '2026-08-02', LADDER_EV(5000, 5000, 5100), M(5000)));
  assert.equal(P.rounding(f5k1, null), null, '5,100 past a 5,000 rung is a full step past it: real');
});

// ── 2 · the last-look stamp moves ONLY on a look ────────────────────────────
// 2026-09-25 optimize-16 w0r (repair round r5): the w0 fix round moved the
// stamp on every new VM, and Today builds a new VM on every automatic reload
// (scrape boundaries, refreshes — even with the menu-bar window hidden). The
// stamp now moves only on the explicit seen event (`markLastLook`), which
// `createLookWatcher` fires after the brief is visible ~2 s with focus.

function smallRoster() {
  return [
    {
      record: rec('fp-eob', 0, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-eob', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up'),
    },
    {
      // A REAL crossing (Spotify counts are exact), recent: Sep 15.
      record: rec('fp-ctm-60k', 1, 'badge', LADDER_EV(60000, 59800, 60200)),
      tuple: tup('fp-ctm-60k', 'milestone-ladder', 'Paper Lanterns', 'spotify', 'streams:spotify', '2026-09-15', '2026-09-15', 'up', M(60000)),
    },
    {
      // A rounded crossing with NO later reading (synthetic series, see the
      // fixture): one unconfirmed step, awaiting confirmation.
      record: rec('fp-aw', 2, 'notify', LADDER_EV(2000, 1950, 2000)),
      tuple: tup('fp-aw', 'milestone-ladder', AWAIT_TITLE, 'youtubemusic', 'streams:youtubemusic', '2026-09-14', '2026-09-21', 'up', M(2000)),
    },
  ];
}

async function vmFrom(rows) {
  const db = freshDb();
  seedCaptures(db);
  seedAwaiting(db);
  const out = publish(db, rows);
  assert.equal(out.ok, true, out.reason);
  const raw = loadFindings(ACCT, { db });
  db.close();
  const A = await import(ADAPTER_URL);
  A.resetLastLookSession();
  return { A, raw, db };
}

test('LAST LOOK: reads and automatic reloads never move the stamp; the seen event does; the next visit re-bases', async () => {
  const store = memoryStorage();
  store.set('sa.findings.lastLook.v1', JSON.stringify({ [ACCT]: { day: '2026-08-25', generation: null } }));
  const { A, raw } = await vmFrom(smallRoster());
  const stamp = () => JSON.parse(store.get('sa.findings.lastLook.v1'))[ACCT];

  // Entry (the digest's load() reads a fresh VM).
  const entry1 = A.normalizeFindingsVM(ACCT, raw);
  const first = A.passFamilies(entry1);
  assert.deepEqual(first.map((f) => [f.id, f.n]), [['cusum-quiet-gainer', 1], ['milestone-ladder', 1]]);
  assert.match(first[0].t, /since you last looked \(data through Aug 25/);
  assert.deepEqual(stamp(), { day: '2026-08-25', generation: null }, 'a read does not write the stamp');

  // Automatic reloads (scrape boundaries, refreshes): new VM objects, nobody
  // looking. Before the fix each one re-based on the previous one.
  for (let i = 0; i < 3; i += 1) {
    const reload = A.normalizeFindingsVM(ACCT, raw);
    assert.deepEqual(A.passFamilies(reload), first);
  }
  assert.deepEqual(stamp(), { day: '2026-08-25', generation: null }, 'reloads do not write the stamp');

  // The seen event: the stamp records what the owner saw; the brief on screen
  // keeps its baseline.
  assert.equal(A.markLastLook(ACCT, entry1), true);
  assert.deepEqual(stamp(), { day: '2026-09-21', generation: 1 });
  assert.deepEqual(A.passFamilies(A.normalizeFindingsVM(ACCT, raw)), first);

  // Leaving Today ends the look; the next visit counts from the new stamp.
  assert.equal(A.endLook(ACCT), true);
  const next = A.normalizeFindingsVM(ACCT, raw);
  assert.deepEqual(A.passFamilies(next), []);
  const st = A.findingsState(next, 'digest');
  assert.equal(st.kind, 'none-new');
  assert.equal(st.onRecord, 3);
  assert.equal(A.sinceLastLook(next).day, '2026-09-21');
  delete globalThis.localStorage;
});

test('LAST LOOK: new data during a look (a sweep) re-reads the stored stamp — never the previous reload', async () => {
  const store = memoryStorage();
  store.set('sa.findings.lastLook.v1', JSON.stringify({ [ACCT]: { day: '2026-08-25', generation: null } }));
  const { A, raw } = await vmFrom(smallRoster());
  A.passFamilies(A.normalizeFindingsVM(ACCT, raw));
  // A later generation arrives while the window is hidden: still since Aug 25.
  const later = A.normalizeFindingsVM(ACCT, Object.assign({}, raw, { generation: 2 }));
  assert.equal(A.sinceLastLook(later).day, '2026-08-25');
  assert.deepEqual(JSON.parse(store.get('sa.findings.lastLook.v1'))[ACCT], { day: '2026-08-25', generation: null });
  delete globalThis.localStorage;
});

test('LOOK WATCHER: seen only after ~2 s visible AND focused; blur, hide or leaving cancels', async () => {
  const store = memoryStorage();
  const { A, raw } = await vmFrom(smallRoster());
  const vm = A.normalizeFindingsVM(ACCT, raw);
  let visible = true;
  let focused = true;
  const timers = [];
  const w = A.createLookWatcher({
    isVisible: () => visible,
    isFocused: () => focused,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { t.live = false; },
  });
  const fire = () => { for (const t of timers.splice(0)) if (t.live) t.fn(); };
  const saved = () => store.get('sa.findings.lastLook.v1');

  assert.equal(A.LOOK_SEEN_MS, 2000);
  // Rendered while the window is hidden (a scheduled sweep): no timer, no stamp.
  visible = false;
  w.shown(ACCT, vm);
  assert.equal(timers.length, 0);
  fire();
  assert.equal(saved(), undefined);

  // Shown and focused, but the owner switches away before 2 s: cancelled.
  visible = true;
  w.wake();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2000);
  w.sleep();
  fire();
  assert.equal(saved(), undefined);

  // Focus is lost exactly as the timer fires: re-checked, not written.
  w.wake();
  focused = false;
  fire();
  assert.equal(saved(), undefined);

  // Visible and focused for the full delay: seen.
  focused = true;
  w.wake();
  assert.equal(w.pending(), true);
  fire();
  assert.deepEqual(JSON.parse(saved())[ACCT], { day: '2026-09-21', generation: 1 });
  assert.equal(w.pending(), false);

  // Leaving Today cancels a pending look and releases the baseline.
  w.shown(ACCT, vm);
  w.left(ACCT);
  assert.equal(w.pending(), false);
  delete globalThis.localStorage;
});

// ── 3 · rounding steps are not crossings ────────────────────────────────────

test('DIGEST + MILESTONES: an unconfirmed rounding step is held back and labelled; a real recent crossing is listed', async () => {
  const store = memoryStorage();
  store.set('sa.findings.lastLook.v1', JSON.stringify({ [ACCT]: { day: '2026-08-25', generation: null } }));
  const { A, raw } = await vmFrom(smallRoster());
  const vm = A.normalizeFindingsVM(ACCT, raw);
  const fam = A.passFamilies(vm).find((f) => f.id === 'milestone-ladder');
  assert.equal(fam.n, 1, 'Awaiting Song 1,950 → 2,000 (no later reading) is not counted; Paper Lanterns 60,000 on Spotify is');
  assert.match(fam.top[0], /^“Paper Lanterns” crossed 60,000 streams on Spotify/);
  const c = A.crossings(vm);
  assert.deepEqual(c.rows.map((r) => r.ttl), ['“Paper Lanterns” crossed 60,000 streams on Spotify']);
  assert.equal(c.rows[0].ageLabel, '6 days ago');
  // 2026-09-25 optimize-16 w0r: held back, never hidden — returned apart, labelled.
  assert.deepEqual(c.awaiting.map((r) => r.ttl), [
    '“Awaiting Song” reached about 2,000 streams on YouTube Music, which rounds to the nearest 100; awaiting confirmation from a later reading',
  ]);
  const record = A.onRecordRows(vm, 'crossings');
  assert.equal(record.length, 2);
  assert.equal(record.find((r) => /Awaiting Song/.test(r.ttl)).why, 'awaiting confirmation from a later reading');
  delete globalThis.localStorage;
});

// ── 4 · the VM agrees with itself ───────────────────────────────────────────

test('VM: presentedTier, counts, presentation.bell and bellCount are one answer; the stored value rides along', () => {
  const db = freshDb();
  seedCaptures(db);
  const out = publish(db, [
    staleCrossing('fp-check', 0, 'Watch the Clock', '2025-03-25'),
    staleCrossing('fp-over', 1, 'The Daydreamer', '2025-04-14'),
    {
      record: rec('fp-eob', 2, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-eob', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up'),
    },
  ]);
  assert.equal(out.ok, true, out.reason);
  // Simulate a decision stored by an EARLIER lane version (the clone's state:
  // Elias's aged Spotify crossings stored as notify).
  db.prepare(`UPDATE finding_notifications SET presented_tier = 'notify', first_notified_generation = 1
    WHERE identity_fp IN ('fp-check', 'fp-over')`).run();
  const vm = loadFindings(ACCT, { db });
  db.close();
  const by = new Map(vm.findings.map((f) => [f.identityFp, f]));
  assert.equal(by.get('fp-check').storedPresentedTier, 'notify');
  assert.equal(by.get('fp-check').presentedTier, 'badge');
  assert.equal(by.get('fp-check').presentation.tier, 'badge');
  for (const f of vm.findings) assert.equal(f.presentedTier, f.presentation.tier, f.identityFp);
  assert.deepEqual(vm.counts, { notify: 1, badge: 2, log: 0, undecided: 0 });
  assert.equal(vm.bellCount, vm.counts.notify);
  assert.equal(fmt.bellRows(vm).length, vm.counts.notify);
});

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_W05_CLONE_DB || CLONE_DB;

test('VM on the owner\'s real clone: no row contradicts itself, and no ≥ 10,000 YouTube Music step is seated', {
  skip: fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine',
}, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    for (const id of [ACCT, DELIA]) {
      const vm = loadFindings(id, { db });
      assert.equal(vm.read, true);
      for (const f of vm.findings) {
        if (f.presentedTier !== null) assert.equal(f.presentedTier, f.presentation.tier, f.identityFp);
        if (f.presentation.rounded && f.detectorId === 'milestone-ladder') {
          assert.match(f.presentation.sentence, /reached about/);
        }
      }
      assert.equal(vm.bellCount, vm.counts.notify, id);
    }
  } finally {
    db.close();
  }
});

test('RE-DECIDE in one generation: seats already granted are honoured first, never more than 3', () => {
  // Four recent, eligible crossings on four songs. Rows b, c, d were seated
  // earlier in generation 7; row a now ranks first (e.g. the capture context
  // changed). Before the fix a took a seat ahead of them: 4 seats.
  const row = (fp, entity) => ({
    identityFp: fp, tier: 'notify', status: 'active', window: { start: '2026-09-15', end: '2026-09-15' },
    evidence: LADDER_EV(60000, 59800, 60200),
    address: { detectorId: 'milestone-ladder', entity, platform: 'spotify', metric: 'streams:spotify', direction: 'up', qualifier: M(60000) },
  });
  const rows = [row('a', 'A'), row('b', 'B'), row('c', 'C'), row('d', 'D')];
  const ctx = P.buildContext({ clock: '2026-09-21', points: [] });
  const plan = P.planLane(rows, {
    ctx,
    generation: 7,
    entityOf: (fp) => fp.toUpperCase(),
    priorOf: (fp) => (fp === 'a' ? null : { entity: fp.toUpperCase(), firstNotifiedGeneration: 7 }),
  });
  assert.deepEqual(plan.map((d) => d.presentedTier), ['badge', 'notify', 'notify', 'notify']);
  assert.equal(plan[0].laneReason, 'budget');
});

// ── 5 · covered lanes name the continuing basis ─────────────────────────────

test('LANE BASIS: Elias\'s Pandora — passive running totals stopped Jun 22, passive rolling 365-day rows continue', () => {
  // Real clone shape: Pandora 'passive' rows with no period end Jun 22 2026;
  // 'passive' rows with period l365 run Aug 23 → Sep 20 2026.
  const pts = [];
  for (const d of ['2026-05-18', '2026-05-25', '2026-06-01', '2026-06-16', '2026-06-18', '2026-06-22']) {
    pts.push({ release_id: 'r1', title: 'Marlow', platform_key: 'pandora', day: d, streams: 900, source: d < '2026-06-16' ? 'imported' : 'passive', period: null });
  }
  for (const d of ['2026-08-23', '2026-09-06', '2026-09-20']) {
    pts.push({ release_id: 'r1', title: 'Marlow', platform_key: 'pandora', day: d, streams: 1200, source: 'passive', period: 'l365' });
  }
  const ctx = P.buildContext({ clock: '2026-09-21', points: pts });
  const row = {
    identityFp: 'fp-p', tier: 'notify', status: 'active', window: { start: '2026-06-22', end: '2026-07-14' },
    evidence: [{ k: 'thresholdDays', vMicros: '21' }, { k: 'observedGapDays', vMicros: '91' }],
    address: { detectorId: 'relative-staleness', entity: 'Marlow', platform: 'pandora', metric: 'streams:pandora', direction: 'n/a', qualifier: '' },
  };
  const [d] = P.planLane([row], { ctx, generation: 54, entityOf: () => 'Marlow' });
  const pres = P.presentationOf(row, d, ctx);
  assert.equal(pres.lane.covered, true);
  assert.equal(pres.lane.lastSource, 'passive');
  assert.equal(pres.lane.newestSource, 'passive');
  assert.equal(pres.lane.newestPeriod, 'l365');
  assert.equal(pres.lane.newestBasis, 'rolling 365-day');
  assert.equal(pres.sentence,
    '“Marlow” on Pandora: stream totals stopped after Jun 22; rolling 365-day captures continue (through Sep 20)');
  assert.equal(P.basisText(null), 'cumulative');
  assert.equal(P.basisText('last_28_days'), 'rolling 28-day');
  assert.equal(P.basisText('l28'), 'rolling 28-day');
  assert.equal(P.basisText('weird'), 'rolling-window');
});

// ── 6 · menu bar fallback counts ────────────────────────────────────────────

test('MENU BAR FALLBACK: count terms are whole units (97 days, not 0)', () => {
  const f = {
    identityFp: 'x', detectorId: 'relative-staleness', entity: 'Paper Lanterns', platform: 'spotify',
    metric: 'streams:spotify', window: { start: '2026-06-16', end: '2026-07-08' },
    evidence: [{ k: 'observedGapDays', vMicros: '97' }, { k: 'medianCadenceDays', vMicros: '7' }],
  };
  assert.equal(fmt.findingSentence(f, 2026),
    'Paper Lanterns on Spotify has no new streams capture for 97 days, against a 7-day median cadence (Jun 16 → Jul 8)');
});
