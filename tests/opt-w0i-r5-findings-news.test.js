'use strict';

// tests/opt-w0i-r5-findings-news.test.js — optimize-16 Wave 0 integration
// (w0i, 2026-09-25), unit r5-findings.
//
// The r5 verifier's open issues:
//   1. FALSE "NOTHING NEW": a rounded crossing CONFIRMED after the last-look
//      stamp was never counted as new (findings-adapter `_isNewSince` compared
//      only window.end and firstSeenGeneration). Repro on the clone: stamp
//      {day: 2026-09-14, generation: 53} → the Digest said "Nothing new since
//      you last looked" while the bell held Amber Signal, confirmed by the
//      Sep 21 reading. The same with no stamp (the last 7 days of captures).
//   2. The on-screen rule ("a later reading stays at or above the rung") did
//      not match the code (a later reading at least one rounding step above
//      the rung, and none falls back under it).
//   3. The Digest subtitle promised "everything found since your last visit".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { loadFindings } = require('../electron/v2/read-models/findings-read-model');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const ACCT = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const LOOK_KEY = 'sa.findings.lastLook.v1';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
};

function row(fp, entity, end, confirmation) {
  return {
    identityFp: fp, detectorId: 'milestone-ladder', entity, platform: 'youtubemusic', metric: 'streams:youtubemusic',
    direction: 'up', window: { start: end, end }, evidence: [], tier: 'badge', status: 'active', presentedTier: 'badge',
    firstSeenGeneration: 4,
    presentation: {
      tier: 'badge', bell: false, reason: null, subject: entity, sentence: null, headline: '“' + entity + '” crossed',
      ageDays: 21, recent: true, sharePpm: null, shareText: null, material: null, rounded: null, confirmation, lane: null,
    },
  };
}

// Elias-shaped: both YouTube Music crossings closed their window Aug 31; Green
// Light was confirmed by the Sep 21 reading of 1,100, Paper Lanterns by the
// Sep 8 reading of 5,200 (the clone's real confirmations).
function raw() {
  return {
    accountId: ACCT, read: true, generation: 54, clock: '2026-09-21', passRan: true,
    findings: [
      row('gl', 'Amber Signal', '2026-08-31', { state: 'confirmed', stepUnits: 100, day: '2026-09-21', valueUnits: 1100 }),
      row('ctm', 'Paper Lanterns', '2026-08-31', { state: 'confirmed', stepUnits: 100, day: '2026-09-08', valueUnits: 5200 }),
    ],
  };
}

async function adapter() {
  const A = await import(url('adapters/findings-adapter.js'));
  A.resetLastLookSession();
  return A;
}

test('a crossing confirmed AFTER the last look is new — the Digest never says "Nothing new" beside it', async () => {
  const A = await adapter();
  store.set(LOOK_KEY, JSON.stringify({ [ACCT]: { day: '2026-09-14', generation: 53 } }));
  A.resetLastLookSession();
  const vm = A.normalizeFindingsVM(ACCT, raw());
  const fams = A.passFamilies(vm);
  const ladder = fams.find((f) => f.id === 'milestone-ladder');
  assert.ok(ladder, 'the confirmed crossing counts');
  assert.equal(ladder.n, 1, 'Amber Signal (confirmed Sep 21) is new; Paper Lanterns (confirmed Sep 8) was already confirmed at the look');
  assert.equal(A.findingsState(vm, 'digest').kind, 'listed');
  store.clear();
});

test('with no look recorded, a confirmation inside the last 7 days of captures is new', async () => {
  store.clear();
  const A = await adapter();
  const vm = A.normalizeFindingsVM(ACCT, raw());
  assert.equal(A.sinceLastLook(vm).kind, 'default');
  assert.equal(A.findingsState(vm, 'digest').kind, 'listed');
  assert.equal(A.passFamilies(vm).find((f) => f.id === 'milestone-ladder').n, 1);
});

test('after a look that saw the confirming reading, nothing is new — and the explanation says it was already there', async () => {
  const A = await adapter();
  store.set(LOOK_KEY, JSON.stringify({ [ACCT]: { day: '2026-09-21', generation: 54 } }));
  A.resetLastLookSession();
  const vm = A.normalizeFindingsVM(ACCT, raw());
  const st = A.findingsState(vm, 'digest');
  assert.equal(st.kind, 'none-new');
  assert.equal(st.recentFindings, 2);
  store.clear();
});

test('an unconfirmed crossing keeps its window end as its news day (no confirmation, no borrowed date)', async () => {
  const A = await adapter();
  store.set(LOOK_KEY, JSON.stringify({ [ACCT]: { day: '2026-09-14', generation: 54 } }));
  A.resetLastLookSession();
  const r = raw();
  r.findings.forEach((f) => { f.presentation.confirmation = null; });
  const vm = A.normalizeFindingsVM(ACCT, r);
  assert.equal(A.passFamilies(vm).length, 0, 'Aug 31 windows predate the Sep 14 look');
  store.clear();
});

test('the rounded-crossing rule is ONE string, printed wherever the rule is stated, and it matches the code', async () => {
  const A = await adapter();
  assert.match(A.ROUNDED_CROSSING_RULE, /at least one rounding step above the rung/);
  assert.match(A.ROUNDED_CROSSING_RULE, /no later reading falls back under it/);
  const c = A.crossings(A.normalizeFindingsVM(ACCT, raw()));
  assert.ok(c.rule.includes(A.ROUNDED_CROSSING_RULE), 'the adapter\'s crossings rule');
  const milestones = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/today/widgets/milestones.js'), 'utf8');
  assert.match(milestones, /\+ ROUNDED_CROSSING_RULE \+ '\.'\)/, 'the On-record popover footer');
  // The old, looser wording is gone from every renderer string.
  for (const rel of ['adapters/findings-adapter.js', 'screens/today/widgets/milestones.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'renderer/social', rel), 'utf8');
    assert.doesNotMatch(src, /stays at or above the rung/, rel);
  }
  // The code the words describe (presentation/findings.js confirmation()): a
  // later reading EQUAL to the rung never confirms; one a full step past does.
  const pres = fs.readFileSync(path.join(ROOT, 'electron/v2/read-models/presentation/findings.js'), 'utf8');
  assert.match(pres, /later\.some\(\(p\) => p\.value < rungUnits\)\) return awaiting;/);
  assert.match(pres, /p\.value - rungUnits >= step/);
});

// 2026-09-30 optimize-16 cleanup: the Digest card (and its subtitle) was cut;
// the adapter's default window is still pinned here.
test('the adapter\'s default since-look window is the last 7 days of captures', async () => {
  const A = await adapter();
  store.clear();
  const vm = A.normalizeFindingsVM(ACCT, raw());
  assert.equal(A.sinceLastLook(vm).label, 'in the last 7 days of captures', 'the same 7 days the adapter uses');
});

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;

test('CLONE: the verifier\'s repro — a Sep 14 look, then Amber Signal confirmed Sep 21, is news', {
  skip: fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine',
}, async () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  let max;
  try { max = JSON.parse(JSON.stringify(loadFindings(ACCT, { db }))); } finally { db.close(); }
  const A = await adapter();
  store.set(LOOK_KEY, JSON.stringify({ [ACCT]: { day: '2026-09-14', generation: 53 } }));
  A.resetLastLookSession();
  const vm = A.normalizeFindingsVM(ACCT, max);
  const st = A.findingsState(vm, 'digest');
  assert.equal(st.kind, 'listed', 'was none-new: "Nothing new since you last looked"');
  const ladder = A.passFamilies(vm).find((f) => f.id === 'milestone-ladder');
  assert.ok(ladder && ladder.n >= 1);
  store.clear();
});
