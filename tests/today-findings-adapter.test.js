'use strict';

// ---------------------------------------------------------------------------
// U7 — the findings feed reaches Today. Contract pins for the READ MODEL
// (electron/v2/read-models/findings-read-model.js) and for every per-widget
// shaper in renderer/social/adapters/findings-adapter.js.
//
// ===========================================================================
// THE FIXTURE IS DERIVED, NOT HAND-MIRRORED. THAT IS THE POINT OF THIS FILE.
// ===========================================================================
// A hand-written "roster row" object would pin the shape this test's author
// BELIEVED the store holds, which is exactly the class of defect the today
// adapter's own D-02 note records (a mapper written against field names no
// producer emits, every row silently falling through to a default). So nothing
// here is typed out by hand below the CANDIDATE level:
//
//   1. candidates are built with the ENGINE's own `makeCandidate`
//      (electron/v2/engine/detectors/shared.js) — the literal contract every
//      real detector emits;
//   2. `buildRoster` (electron/v2/engine/findings.js) hashes them into the FULL
//      R14 records, the identity tuples and the findings root;
//   3. `publishRoster` (the 045/051 write model) persists them into a REAL
//      migrated SQLite database;
//   4. `decideNotifications` (the 046 notify lane) spends the real 3-seat
//      budget and the real one-seat-per-entity rule over them;
//   5. `loadFindings` reads them back, and THAT is what the renderer shapers
//      are pinned against.
//
// If any layer in that chain changes its persisted shape, this file fails —
// which is the only way an adapter pin is worth anything.
//
// The candidates deliberately exercise every detector family the engine ships,
// both directions, an entity that appears on TWO platforms (the matchup join),
// an entity with a qualifier (the ladder rung) and one without.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { makeCandidate, microsString } = require('../electron/v2/engine/detectors/shared');
const { buildRoster } = require('../electron/v2/engine/findings');
const { publishRoster, FINDINGS_UNATTRIBUTED_ACCOUNT_ID } = require('../electron/v2/write-models/findings');
const { decideNotifications } = require('../electron/v2/findings/notify-lane');
const { loadFindings } = require('../electron/v2/read-models/findings-read-model');

const ADAPTER_URL = pathToFileURL(
  path.join(__dirname, '..', 'renderer', 'social', 'adapters', 'findings-adapter.js')
).href;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'u7-findings-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });

let dbSeq = 0;
function freshDb() {
  dbSeq += 1;
  const db = new DatabaseSync(path.join(TMP, `u7-${dbSeq}.db`));
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  return db;
}

/** Whole units → the engine's canonical decimal micros string. */
const M = (n) => microsString(BigInt(n) * 1000000n);
// 2026-09-25 optimize-16 w0: COUNT terms (days, weeks, samples, runs) are NOT
// micros. The engine's `microsString()` only stringifies, and the detectors
// emit these as whole units — the owner's store holds `observedGapDays: "97"`
// for a 97-day gap. This fixture scaled them by a million (M()), which pinned
// the adapter's old habit of dividing them back down; on real data that read
// every gap and week count as 0. They are now whole-unit strings, as emitted.
const C = (n) => microsString(BigInt(n));

const ACCOUNT = 'acct-u7';
const OTHER_ACCOUNT = 'acct-other';

/**
 * The candidate set. Every field here is a DETECTOR OUTPUT field; the evidence
 * keys are copied from each detector's own emission block, so a detector that
 * renames a term fails the shaper pin that reads it.
 */
function candidates() {
  return [
    // milestone-ladder · Marlow on Spotify. Notify tier, carries a rung qualifier.
    makeCandidate({
      detectorId: 'milestone-ladder', entity: 'Marlow', platform: 'spotify', metric: 'streams:spotify',
      start: '2026-08-01', end: '2026-08-02', direction: 'up', qualifier: M(5000), tier: 'notify',
      evidence: [
        { k: 'thresholdMicros', vMicros: M(5000) },
        { k: 'previousValueMicros', vMicros: M(4900) },
        { k: 'currentValueMicros', vMicros: M(5200) },
        { k: 'deltaMicros', vMicros: M(300) },
      ],
    }),
    // milestone-ladder · THE SAME ENTITY on a second platform — the matchup join.
    makeCandidate({
      detectorId: 'milestone-ladder', entity: 'Marlow', platform: 'applemusic', metric: 'streams:applemusic',
      start: '2026-08-01', end: '2026-08-02', direction: 'up', qualifier: M(1000), tier: 'badge',
      evidence: [
        { k: 'thresholdMicros', vMicros: M(1000) },
        { k: 'previousValueMicros', vMicros: M(950) },
        { k: 'currentValueMicros', vMicros: M(1300) },
        { k: 'deltaMicros', vMicros: M(350) },
      ],
    }),
    // relative-staleness · a measured SILENCE. direction 'n/a', and the only
    // family that produces a gap bar.
    makeCandidate({
      detectorId: 'relative-staleness', entity: 'account:spotify', platform: 'spotify',
      metric: 'monthly_listeners', start: '2026-07-20', end: '2026-08-10',
      direction: 'n/a', tier: 'notify',
      evidence: [
        { k: 'medianCadenceDays', vMicros: C(1) },
        { k: 'thresholdDays', vMicros: C(7) },
        { k: 'observedGapDays', vMicros: C(21) },
        { k: 'cadenceSampleCount', vMicros: C(9) },
        { k: 'lastValueMicros', vMicros: M(42000) },
      ],
    }),
    // cusum-quiet-gainer · the riser family.
    makeCandidate({
      detectorId: 'cusum-quiet-gainer', entity: 'Nightdrive', platform: 'spotify',
      metric: 'streams:spotify', start: '2026-07-06', end: '2026-08-03',
      direction: 'up', tier: 'notify',
      evidence: [
        { k: 'cusumMicros', vMicros: M(900) },
        { k: 'decisionIntervalMicros', vMicros: M(400) },
        { k: 'slackMicros', vMicros: M(50) },
        { k: 'weeklyDeltaMicros', vMicros: M(620) },
        { k: 'baselineMedianMicros', vMicros: M(120) },
        { k: 'baselineMadMicros', vMicros: M(30) },
        { k: 'baselineSampleCount', vMicros: C(12) },
        { k: 'sustainedWeeksCount', vMicros: C(4) },
        { k: 'cadenceDays', vMicros: C(7) },
      ],
    }),
    // mad-rate-outlier · direction DOWN, which is the severity fork.
    makeCandidate({
      detectorId: 'mad-rate-outlier', entity: 'Marlow', platform: 'spotify', metric: 'streams:spotify',
      start: '2026-08-08', end: '2026-08-09', direction: 'down', tier: 'badge',
      evidence: [
        { k: 'rateMicrosPerDay', vMicros: M(3) },
        { k: 'baselineMedianMicros', vMicros: M(40) },
        { k: 'baselineMadMicros', vMicros: M(6) },
        { k: 'deviationMicros', vMicros: M(37) },
        { k: 'baselineSampleCount', vMicros: C(14) },
        { k: 'gapDays', vMicros: C(1) },
        { k: 'runLengthCount', vMicros: C(2) },
        { k: 'modZThresholdTenths', vMicros: C(35) },
      ],
    }),
  ];
}

/** Engine → write model → notify lane → read model. Returns the read VM. */
function seed(db, { accountId = ACCOUNT, cands = candidates(), generation = 1 } = {}) {
  const built = buildRoster(cands, { datasetNow: '2026-08-12' });
  assert.equal(built.refusals.length, 0, 'the fixture candidates must not be refused by the engine');
  publishRoster({
    accountId,
    records: built.records,
    identityTuples: built.identityTuples,
    findingsRoot: built.findingsRoot.root,
    generation,
    evaluatedOver: { u: 'u7-test' },
    publishedAt: '2026-08-12T00:00:00Z',
  }, { db });
  const decided = decideNotifications({
    accountId, generation, decidedAt: '2026-08-12T00:00:01Z',
    identityTuples: built.identityTuples, db,
  });
  assert.equal(decided.ok, true, decided.reason || 'the notify lane must decide the fixture roster');
  return { built, vm: loadFindings(accountId, { db }) };
}

async function adapter() { return import(ADAPTER_URL); }

/** The read model's payload, put through the renderer adapter's normalizer. */
async function renderVM(readVM) {
  const A = await adapter();
  return { A, vm: A.normalizeFindingsVM(readVM.accountId, readVM) };
}

// ===========================================================================
// 1 · THE READ MODEL
// ===========================================================================

test('read model: returns the published roster joined to the lane, in PUBLISHED ORDER', () => {
  const db = freshDb();
  const { built, vm } = seed(db);

  assert.equal(vm.read, true);
  assert.equal(vm.reason, null);
  assert.equal(vm.generation, 1);
  assert.equal(vm.findings.length, 5);

  // The order is the write model's `ORDER BY order_key COLLATE BINARY` and this
  // read model never re-sorts. Pinned against the STORED order keys themselves,
  // which are opaque sort tokens — never parsed for a score.
  const keys = vm.findings.map((f) => f.orderKey);
  assert.deepEqual(keys, keys.slice().sort(), 'rows must arrive in ascending order_key');
  assert.equal(vm.findingsRoot, built.findingsRoot.root, 'the root is read off the roster, not recomputed');
});

test('read model: publishes the ENGINE tier and the LANE tier as separate fields', () => {
  const db = freshDb();
  const { vm } = seed(db);
  for (const f of vm.findings) {
    assert.ok(['notify', 'badge', 'log'].includes(f.tier), 'the engine tier is carried verbatim');
    assert.ok(['notify', 'badge', 'log'].includes(f.presentedTier), 'the lane decided every fixture row');
  }
  // The lane's budget is 3 seats and the fixture offers 3 notify-tier findings
  // on 3 distinct entities, so all three seat.
  assert.deepEqual(vm.counts, { notify: 3, badge: 2, log: 0, undecided: 0 });
});

test('read model: a roster row the lane has NOT decided is presentedTier null, never its engine tier', () => {
  const db = freshDb();
  // Publish WITHOUT running the lane: the join has nothing to find.
  const built = buildRoster(candidates(), { datasetNow: '2026-08-12' });
  publishRoster({
    accountId: ACCOUNT, records: built.records, identityTuples: built.identityTuples,
    findingsRoot: built.findingsRoot.root, generation: 1,
    evaluatedOver: { u: 'u7-test' }, publishedAt: '2026-08-12T00:00:00Z',
  }, { db });

  const vm = loadFindings(ACCOUNT, { db });
  assert.equal(vm.read, true);
  assert.equal(vm.counts.undecided, 5, 'undecided is its own count, not folded into badge');
  for (const f of vm.findings) {
    assert.equal(f.presentedTier, null, '"the lane has not decided" is not "the lane decided badge"');
    assert.ok(f.tier, 'the engine tier is still there — only the PRESENTATION is unknown');
  }
});

test('read model: micros stay decimal STRINGS — nothing is Number()ed on the way out', () => {
  const db = freshDb();
  const { vm } = seed(db);
  for (const f of vm.findings) {
    assert.equal(typeof f.rankScoreMicros, 'string');
    assert.match(f.rankScoreMicros, /^\d+$/);
    assert.equal(typeof f.orderKey, 'string');
    for (const e of f.evidence) {
      assert.equal(typeof e.vMicros, 'string', `${f.detectorId}/${e.k} must stay a string`);
      assert.match(e.vMicros, /^\d+$/);
    }
  }
});

test('read model: is ACCOUNT-SCOPED — one account never sees another account\'s roster', () => {
  const db = freshDb();
  seed(db, { accountId: ACCOUNT });
  // A second account publishes its own (empty-of-these) roster. Pre-051 this
  // retired the first account's rows; the read must still show them.
  seed(db, {
    accountId: OTHER_ACCOUNT,
    cands: [candidates()[3]],
  });

  const mine = loadFindings(ACCOUNT, { db });
  const theirs = loadFindings(OTHER_ACCOUNT, { db });
  assert.equal(mine.findings.length, 5, 'publishing another account must not supersede this one');
  assert.equal(theirs.findings.length, 1);
  for (const f of theirs.findings) {
    assert.equal(f.detectorId, 'cusum-quiet-gainer');
  }
  // The echoed `accountId` must name the account actually requested, never
  // the other one — the field a caller uses to know WHOSE roster it is
  // holding must track the scope exactly.
  assert.equal(mine.accountId, ACCOUNT);
  assert.equal(theirs.accountId, OTHER_ACCOUNT);
});

test('read model: accountId is echoed CONSISTENTLY across every refusal path', () => {
  const db = freshDb();

  // (a) unattributed-sentinel: `id` IS a well-formed, known account identifier
  // (just refused on policy grounds) and must be echoed — previously this
  // path left `accountId` at `null`, indistinguishable from "no id given",
  // while the read-failed path (c) already echoed it. Same treatment now.
  const sentinel = loadFindings(FINDINGS_UNATTRIBUTED_ACCOUNT_ID, { db });
  assert.equal(sentinel.read, false);
  assert.equal(sentinel.reason, 'unattributed-sentinel');
  assert.equal(
    sentinel.accountId,
    FINDINGS_UNATTRIBUTED_ACCOUNT_ID,
    'a refused-but-known id must be echoed, not silently dropped to null',
  );

  // (b) account-required: input was empty, so there is genuinely no
  // well-formed id to echo — this one correctly stays null. Proves the fix
  // did not overcorrect into echoing malformed input.
  const noAccount = loadFindings('', { db });
  assert.equal(noAccount.read, false);
  assert.equal(noAccount.accountId, null);

  // (c) read-failed: the treatment (a) was made consistent with — still
  // echoes the requested id.
  db.exec('DROP TABLE finding_notifications');
  const broken = loadFindings(ACCOUNT, { db });
  assert.equal(broken.read, false);
  assert.equal(broken.accountId, ACCOUNT);
});

test('read model: THREE distinct empties, and none of them is another', () => {
  const db = freshDb();

  // (a) never published for this account → read, nothing live.
  const empty = loadFindings('acct-never', { db });
  assert.equal(empty.read, true, 'an account with no roster was still READ');
  assert.equal(empty.generation, null, 'nothing live is generation null, never 0');
  assert.deepEqual(empty.findings, []);

  // (b) no database handle at all → NOT read. This is the state that must never
  // be rendered as "no findings".
  const unread = loadFindings(ACCOUNT, { db: null });
  assert.equal(unread.read, false);
  assert.ok(unread.reason, 'an unread store always names its reason');

  // (c) no account id → refused, and refused is not empty either.
  const noAccount = loadFindings('', { db });
  assert.equal(noAccount.read, false);
  assert.equal(noAccount.reason, 'account-required');
});

test('read model: the 051 sentinel is INVISIBLE — it is refused, never rendered as a roster', () => {
  const db = freshDb();
  const out = loadFindings(FINDINGS_UNATTRIBUTED_ACCOUNT_ID, { db });
  assert.equal(out.read, false);
  assert.equal(out.reason, 'unattributed-sentinel');
  assert.deepEqual(out.findings, [], 'unattributable rows never reach a real account\'s feed');
  assert.equal(out.accountId, FINDINGS_UNATTRIBUTED_ACCOUNT_ID, 'the refused id is still named, not dropped');
});

test('read model: NEVER THROWS — a broken store is a typed absence, not an exception', () => {
  const db = freshDb();
  db.exec('DROP TABLE finding_notifications');
  let out;
  assert.doesNotThrow(() => { out = loadFindings(ACCOUNT, { db }); });
  assert.equal(out.read, false);
  assert.match(out.reason, /^read-failed: /);
});

// ===========================================================================
// 2 · THE RENDERER ADAPTER — one contract pin per parked widget seam
// ===========================================================================

test('adapter: normalizeFindingsVM refuses to call an unread payload empty', async () => {
  const A = await adapter();
  for (const bad of [null, undefined, {}, { read: false, reason: 'no-database' }, { findings: [] }]) {
    const vm = A.normalizeFindingsVM('a1', bad);
    assert.equal(vm.read, false, `${JSON.stringify(bad)} is UNREAD, not empty`);
    assert.equal(vm.generation, null);
    assert.deepEqual(vm.findings, []);
  }
});

test('adapter: every shaper returns null for NO READING — never an empty array', async () => {
  const A = await adapter();
  const unread = A.normalizeFindingsVM('a1', { read: false, reason: 'no-channel' });
  assert.equal(A.notifyTierRows(unread), null);
  assert.equal(A.badgeTierRows(unread), null);
  assert.equal(A.passFamilies(unread), null);
  assert.equal(A.riserRows(unread), null);
  assert.equal(A.crossings(unread), null);
  assert.equal(A.matchupSet(unread), null);
  assert.equal(A.errorFindings(unread), null);
  assert.equal(A.findingsRootShort(unread), null);
});

test('adapter: a READ but EMPTY roster is [] — a real answer, distinct from null', async () => {
  const db = freshDb();
  const A = await adapter();
  const vm = A.normalizeFindingsVM('acct-never', loadFindings('acct-never', { db }));
  assert.equal(vm.read, true);
  assert.deepEqual(A.notifyTierRows(vm), [], 'read-and-empty is [], not null');
  assert.deepEqual(A.badgeTierRows(vm), []);
  assert.deepEqual(A.passFamilies(vm), []);
  assert.deepEqual(A.riserRows(vm), []);
  assert.deepEqual(A.crossings(vm).rows, []);
  // A matched set needs two sides; an empty roster has none, so there is no
  // matchup — which is `null` for THIS shaper by contract (the widget tells the
  // two apart with its own read flag).
  assert.equal(A.matchupSet(vm), null);
  assert.deepEqual(A.errorFindings(vm), []);
});

// ── notify-findings ─────────────────────────────────────────────────────────

test('adapter/notify-findings: `[{ ttl, sev, gap, act }]` from the LANE\'s seats', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const rows = A.notifyTierRows(vm);

  assert.equal(rows.length, 3, 'exactly the lane\'s three seats');
  for (const r of rows) {
    assert.equal(typeof r.ttl, 'string');
    assert.ok(r.ttl.length > 0);
    assert.ok(['error', 'watch'].includes(r.sev), 'sev is the widget\'s two-value domain');
    assert.ok(r.act && typeof r.act.route === 'string', 'act carries a ROUTE NAME, never an href');
    assert.ok(!/href|http/i.test(r.act.route));
  }

  // The gap bar is drawn ONLY where a silence was measured.
  const withGap = rows.filter((r) => r.gap !== null);
  assert.equal(withGap.length, 1, 'only relative-staleness measures a silence');
  // 2026-09-25 optimize-16 w0r: the format kernel (unit 0.6) may print an
  // off-year date with a comma ("Jul 20, 2026"); either form is the same date.
  const noComma = (x) => String(x).replace(/, (\d{4})$/, ' $1');
  assert.deepEqual({ ...withGap[0].gap, fromLabel: noComma(withGap[0].gap.fromLabel), toLabel: noComma(withGap[0].gap.toLabel) },
    { days: 21, fromLabel: 'Jul 20 2026', toLabel: 'Aug 10 2026' });
  assert.equal(withGap[0].sev, 'error', 'a stopped capture is error severity');
});

test('adapter/notify-findings: the labelled silence is the DETECTOR\'s measured gap, not a date subtraction', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const gap = A.notifyTierRows(vm).filter((r) => r.gap)[0].gap;
  // The window is 2026-07-20 → 2026-08-10, which is 21 days apart — and the
  // detector's `observedGapDays` is 21 too. The pin is that the ADAPTER read the
  // evidence term: change the evidence and the number must follow the evidence.
  const f = vm.findings.filter((x) => x.detectorId === 'relative-staleness')[0];
  assert.equal(A.evidenceUnits(f, 'observedGapDays'), gap.days);
});

// ── badge-findings ──────────────────────────────────────────────────────────

test('adapter/badge-findings: `[{ ttl, ev }]`, and `ev` labels agree with their units', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const rows = A.badgeTierRows(vm);

  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(typeof r.ttl, 'string');
    assert.equal(typeof r.ev, 'string');
  }
  const ladder = rows.filter((r) => /crossed 1,000/.test(r.ttl))[0];
  assert.ok(ladder, 'the demoted-to-badge ladder crossing is present');
  // 1_000_000_000 micros is 1,000 units. The key's `Micros` suffix is dropped
  // exactly because the value was converted — a `thresholdMicros 1,000` label
  // would be wrong by a factor of a million.
  assert.match(ladder.ev, /threshold 1,000/);
  assert.ok(!/Micros 1,000/.test(ladder.ev), 'a converted value never keeps the Micros label');
});

// ── digest ──────────────────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w0 (decision 1, today-digest-not-since-last-visit):
// the digest no longer counts the whole pass. It counts what is NEW since the
// per-artist last-look stamp (or, with none, the last 7 days of captures),
// leaves out suppressed / log-tier rows, and counts DISTINCT SUBJECTS — so
// Marlow's Spotify and Apple Music crossings fold into one. The two pins below
// set a last-look stamp older than every fixture window, then assert the new
// contract; they replace "every live finding is counted exactly once".
function withLastLook(A, accountId, day) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };
  globalThis.localStorage.setItem('sa.findings.lastLook.v1', JSON.stringify({ [accountId]: { day, generation: null } }));
  A.resetLastLookSession();
}

test('adapter/digest: `[{ n, t, label, sev }]`, one entry per detector family', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  withLastLook(A, vm.accountId, '2026-07-01');
  const fams = A.passFamilies(vm);

  const byLabel = new Map(fams.map((f) => [f.label, f]));
  assert.deepEqual(
    [...byLabel.keys()].sort(),
    ['capture gaps', 'ladder crossings', 'rate outliers', 'sustained rises'],
    'every family the engine ships has a two-word face label',
  );
  assert.equal(byLabel.get('ladder crossings').n, 1, 'Marlow on two platforms is ONE subject');
  assert.equal(byLabel.get('capture gaps').sev, 'error');
  assert.equal(byLabel.get('sustained rises').sev, 'watch');

  for (const f of fams) {
    assert.ok(Number.isInteger(f.n) && f.n > 0);
    assert.match(f.t, /since you last looked/);
  }
  delete globalThis.localStorage;
});

test('adapter/digest: family order is the PUBLISHED ROSTER order, never a count sort', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  withLastLook(A, vm.accountId, '2026-07-01');
  const fams = A.passFamilies(vm);
  const firstSeen = [];
  for (const f of vm.findings) {
    if (firstSeen.indexOf(f.detectorId) === -1) firstSeen.push(f.detectorId);
  }
  const expected = firstSeen.map((id) => A.familyOf(id).label);
  assert.deepEqual(fams.map((f) => f.label), expected);
  delete globalThis.localStorage;
});

// ── quiet-gainers ───────────────────────────────────────────────────────────

test('adapter/quiet-gainers: `[{ t, now, base, mult }]` from the cusum family only', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const rows = A.riserRows(vm);

  assert.equal(rows.length, 1, 'a riser is the cusum family and nothing else');
  assert.deepEqual(
    { t: rows[0].t, now: rows[0].now, base: rows[0].base },
    { t: 'Nightdrive', now: 620, base: 120 },
  );
  // The widget scales its bars off Math.max(...now), so both figures must be
  // finite numbers or the whole card renders NaN.
  assert.ok(Number.isFinite(rows[0].now) && Number.isFinite(rows[0].base));
  // 620/120 = 5.166…, FLOORED to one decimal. A floored multiple never
  // overstates the pace.
  assert.equal(rows[0].mult, '~5.1× its baseline pace');
});

test('adapter/quiet-gainers: a zero baseline states the absence instead of dividing by it', async () => {
  const db = freshDb();
  const cands = candidates().map((c) => {
    if (c.detectorId !== 'cusum-quiet-gainer') return c;
    return {
      ...c,
      evidence: c.evidence.map((e) => (
        e.k === 'baselineMedianMicros' ? { k: e.k, vMicros: '0' } : e
      )),
    };
  });
  const { A, vm } = await renderVM(seed(db, { cands }).vm);
  const row = A.riserRows(vm).filter((r) => r.t === 'Nightdrive')[0];
  assert.equal(row.base, 0, 'a measured zero baseline is still a measurement');
  assert.match(row.mult, /baseline week is zero/);
  assert.ok(!/×/.test(row.mult), 'no ∞× and no fabricated 0× is printed');
});

// ── milestones ──────────────────────────────────────────────────────────────

test('adapter/milestones: `{ rows:[{ttl,stampLabel}], rule, provenance }`, dated to the CROSSING', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const c = A.crossings(vm);

  assert.equal(c.rows.length, 2);
  for (const r of c.rows) {
    // B4: the stamp is a DISPLAY date, never a raw ISO on the face.
    assert.ok(!/^\d{4}-\d{2}-\d{2}$/.test(r.stampLabel), 'stampLabel is the display register');
    // 2026-09-25 optimize-16 w0r: "Aug 2, 2026" (format kernel 0.6) or "Aug 2 2026".
    assert.equal(String(r.stampLabel).replace(/, (\d{4})$/, ' $1'), 'Aug 2 2026', 'the LATER capture — the one at or above the rung');
  }
  assert.match(c.rule, /straddle a rung/);
  assert.match(c.provenance, /Spotify/);
  assert.match(c.provenance, /Apple Music/);
  assert.ok(!/import/i.test(c.provenance), 'provenance never claims an import it cannot see');
});

test('adapter/milestones: the rung in the sentence is the QUALIFIER, in whole units', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const c = A.crossings(vm);
  // The qualifier persists as micros ('5000000000'); the face says 5,000.
  const ladder = vm.findings.filter((f) => f.detectorId === 'milestone-ladder' && f.platform === 'spotify')[0];
  assert.equal(ladder.qualifier, '5000000000', 'the stored qualifier is the micros string');
  assert.ok(c.rows.some((r) => /crossed 5,000 streams/.test(r.ttl)));
});

// ── cross-platform-matchup ──────────────────────────────────────────────────

test('adapter/cross-platform-matchup: `of` is the MATCHED-SET SUM built by joining rows', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const m = A.matchupSet(vm);

  assert.ok(m, 'Marlow carries a finding on two platforms — that is the matched set');
  assert.equal(m.rows.length, 2);
  assert.deepEqual(m.rows.map((r) => r.k), ['spotify', 'applemusic']);
  assert.deepEqual(m.rows.map((r) => r.lbl), ['Spotify', 'Apple Music'], 'B3: no raw platform key on a face');
  assert.deepEqual(m.rows.map((r) => r.w), [5200, 1300]);
  // THE DENOMINATOR IS THE SUM OF THE SIDES — not a platform total, not a
  // capture total. This is the whole claim the card's note makes.
  assert.equal(m.of, 6500);
  assert.equal(m.of, m.rows.reduce((a, r) => a + r.w, 0));
  assert.match(m.note, /THE DENOMINATOR IS THE MATCHED SET/);
  assert.match(m.title, /Spotify/, 'the larger side names itself in the finding sentence');
});

test('adapter/cross-platform-matchup: ONE side is not a matchup — null, never a lone bar', async () => {
  const db = freshDb();
  // Drop the Apple Music sibling: Marlow now has a ladder finding on one platform
  // only (the rate-outlier row carries no comparable level).
  const cands = candidates().filter((c) => c.platform !== 'applemusic');
  const { A, vm } = await renderVM(seed(db, { cands }).vm);
  assert.equal(A.matchupSet(vm), null, 'a single bar is a measurement, not a matchup');
});

test('adapter/cross-platform-matchup: a side with no comparable level is left OUT of the denominator', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const m = A.matchupSet(vm);
  // Marlow ALSO carries a mad-rate-outlier finding on spotify, whose evidence is
  // a RATE, not a level. It must not appear as a third side and must not enter
  // `of` — a rate summed into a stream total would make the denominator a lie.
  assert.equal(m.rows.length, 2);
  assert.equal(m.of, 6500, 'the rate finding contributes nothing, not even a zero');
});

// ── the alarm rail + team-integrity ─────────────────────────────────────────

test('adapter/alarm-rail: errorFindings is the presented notify tier at error severity', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const errs = A.errorFindings(vm);

  assert.equal(errs.length, 1);
  assert.deepEqual(errs[0], { label: 'Spotify account', entity: 'account:spotify', gapDays: 21 });
  // B3 again: the rail prints `label`, and `account:spotify` is a store key.
  assert.ok(!/:/.test(errs[0].label), 'the raw engine entity never reaches the rail\'s copy');
});

test('adapter/alarm-rail: gapDays is null for a non-gap finding — null is not zero days', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const nonGap = vm.findings.filter((f) => f.detectorId === 'milestone-ladder')[0];
  assert.equal(A.evidenceUnits(nonGap, 'observedGapDays'), null, 'Number(null) would have been 0');
});

test('adapter/team-integrity: findingsRootShort is a LOCAL 8-char root, and null when nothing is live', async () => {
  const db = freshDb();
  const seeded = seed(db);
  const { A, vm } = await renderVM(seeded.vm);
  const short = A.findingsRootShort(vm);
  assert.equal(short.length, 8);
  assert.equal(short, seeded.built.findingsRoot.root.slice(0, 8));

  const emptyVm = A.normalizeFindingsVM('acct-never', loadFindings('acct-never', { db }));
  assert.equal(A.findingsRootShort(emptyVm), null, 'no live roster means no root to show');
});

// ── the honesty rules that cut across every shaper ──────────────────────────

test('adapter: unitsFromMicros never turns a missing measurement into a zero', async () => {
  const A = await adapter();
  for (const bad of [null, undefined, '', 'abc', '12.5', -1, 42, {}]) {
    assert.equal(A.unitsFromMicros(bad), null, `${JSON.stringify(bad)} must be null, not 0`);
  }
  assert.equal(A.unitsFromMicros('0'), 0, 'a MEASURED zero is still zero');
  assert.equal(A.unitsFromMicros('5000000000'), 5000);
  // Beyond IEEE-double exactness → null rather than a silently wrong number.
  assert.equal(A.unitsFromMicros('9'.repeat(40)), null);
});

test('adapter: no sentence anywhere makes a CAUSAL or predictive claim', async () => {
  const db = freshDb();
  const { A, vm } = await renderVM(seed(db).vm);
  const sentences = []
    .concat(A.notifyTierRows(vm).map((r) => r.ttl))
    .concat(A.badgeTierRows(vm).map((r) => r.ttl))
    .concat(A.passFamilies(vm).map((f) => f.t))
    .concat(A.crossings(vm).rows.map((r) => r.ttl))
    .concat([A.matchupSet(vm).title, A.matchupSet(vm).kicker]);

  // The engine emits no prose, so every one of these is composed by the adapter.
  // These are the words that would turn a reading into a story.
  const FORBIDDEN = /\b(because|due to|caused|driven by|thanks to|will|should|expect|likely|suggests|indicates|means that)\b/i;
  for (const s of sentences) {
    assert.ok(!FORBIDDEN.test(s), `non-causal rule violated: "${s}"`);
  }
});

test('adapter: returns RAW strings — escaping is the view\'s job, so no markup leaks out', async () => {
  const db = freshDb();
  // An entity title carrying markup is a DB string and must survive unescaped
  // through the adapter, so the widget's own escapeHtml is the single encoder.
  const evil = '<img src=x onerror=alert(1)>';
  const cands = candidates().map((c) => (
    c.entity === 'Nightdrive' ? { ...c, entity: evil } : c
  ));
  const { A, vm } = await renderVM(seed(db, { cands }).vm);

  const riser = A.riserRows(vm)[0];
  assert.equal(riser.t, evil, 'the adapter passes the DB string through verbatim');
  const all = A.notifyTierRows(vm).map((r) => r.ttl).join(' ');
  assert.ok(all.indexOf(evil) !== -1, 'and does not pre-escape it either');
  assert.ok(!/&lt;|&amp;/.test(all), 'double-encoding is the bug the raw contract prevents');
});

test('adapter: an unknown detector still gets a true address and a neutral family', async () => {
  const A = await adapter();
  const fam = A.familyOf('some-future-detector');
  assert.equal(fam.label, 'other findings');
  assert.equal(fam.sev, null, 'an unknown family is never coloured as an error');
  const sentence = A.findingSentence({
    detectorId: 'some-future-detector', entity: 'Marlow', platform: 'spotify',
    metric: 'streams:spotify', direction: 'up', evidence: [],
    window: { start: '2026-08-01', end: '2026-08-02' },
  });
  assert.match(sentence, /some-future-detector/, 'the detector names itself rather than being dropped');
  assert.match(sentence, /Marlow/);
});

// ===========================================================================
// 3 · THE WIDGET WIRING — all nine templates U7 was asked to account for
// ===========================================================================
//
// Six templates CONSUME the roster through FR-7's `load(cfg, api)` seam
// (board.js §2b). Three deliberately do not, and each of those three has a
// reason that is a fact about the data rather than an omission — so they are
// pinned here too, by name, and a future edit that silently wires one of them to
// the roster has to change this list first.
// ---------------------------------------------------------------------------

function rendererUrl(rel) {
  return pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', rel)).href;
}

/**
 * Source with COMMENTS REMOVED.
 *
 * Every "this file never does X" assertion below is about CODE, and these files
 * document what they refuse in prose — `notify-findings.js`'s header literally
 * reads "no `window.api`", and `team-integrity.js`'s records the artifact's
 * `hchip ok` state it cannot reach. Matching raw source would fail on the very
 * comments that state the rule, so the comments come out first and the
 * assertions bite on the emissions.
 */
function widgetCode(tpl) {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'social', 'screens', 'today', 'widgets', `${tpl}.js`),
    'utf8',
  );
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')   // block comments
    .replace(/(^|\n)\s*\/\/[^\n]*/g, '$1'); // line comments
}

async function loadBoard() {
  // The board's synchronous members read `activeWorkspaceName()`, which touches
  // no DOM; the widget barrel registers every template on import.
  globalThis.window = globalThis.window || {};
  const board = await import(rendererUrl('screens/today/board.js'));
  await import(rendererUrl('screens/today/widgets/index.js'));
  return board;
}

/** The templates that read the finding roster through the FR-7 data seam. */
// 2026-09-30 optimize-16 cleanup: notify-findings, badge-findings, digest and
// cross-platform-matchup were cut from Today and deleted.
const FINDINGS_CONSUMERS = Object.freeze([
  'quiet-gainers',
  'milestones',
]);

test('widgets: every findings template declares the FR-7 load() seam', async () => {
  const { allWidgets, hasWidgetLoad } = await loadBoard();
  const W = allWidgets();
  for (const tpl of FINDINGS_CONSUMERS) {
    assert.ok(W[tpl], `${tpl} is not registered`);
    assert.ok(hasWidgetLoad(W[tpl]),
      `${tpl} must declare load(cfg, api) — without it board.js calls render() with two arguments `
      + 'and the card can never receive a reading');
  }
});

test('widgets: explore-pin keeps its own load() and seeds the shared findings read', async () => {
  const { allWidgets, hasWidgetLoad } = await loadBoard();
  const W = allWidgets();
  assert.ok(hasWidgetLoad(W['explore-pin']), 'explore-pin was already on the seam and stays on it');
  const src = widgetCode('explore-pin');
  assert.match(src, /loadFindingsVM/, 'its load() seeds the shared VM so note() can state the graded tiers');
  // The pin's own figure is a RE-RUN, not a finding. Nothing may join them —
  // stated on the FACE (in the note's own sentence), not only in a comment.
  assert.match(src, /THIS ANSWER IS NOT ONE OF THEM/);
});

test('widgets: no findings template reaches window.api directly — adapters own the async boundary', () => {
  for (const tpl of FINDINGS_CONSUMERS.concat(['explore-pin'])) {
    const code = widgetCode(tpl);
    // `team-integrity` legitimately probes for the BRIDGE's existence
    // (`globalThis.window && globalThis.window.api`) before opening its
    // card-owned lane; what no template may do is REACH THROUGH it to a channel.
    assert.ok(!/\.api\s*\.\s*\w+\s*\.\s*\w+\s*\(/.test(code),
      `${tpl} must call an ADAPTER, never a window.api channel — that boundary is a renderer law`);
    assert.ok(!/ipcRenderer/.test(code), `${tpl} must not reach ipcRenderer`);
  }
});
