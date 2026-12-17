'use strict';

// today-integrity-agreement.test.js — U2.5 / F-05 (audit).
//
// F-05: `integrityState(vm)` counted every 'up' device toward the agreement
// pill regardless of whether it carried a comparable findings hash. One
// device 'up' with a hash and one device 'up' with `chip: null` rendered
// "2 of 2 devices agree" — a claim that a comparison happened when it never
// did. `state: 'up'` means "online"; it says nothing about whether the
// device computed a hash to compare (today-adapter.js's loadIntegrity, the
// device shape). This file pins the fix: affirmative agreement requires at
// least TWO comparable (non-null, mutually equal) hashes. Short of that, the
// state is `awaiting` — a distinguishable neutral state, never dressed up as
// agreement and never folded into `diverged`.
//
// Pure-render module: no DOM, no window.api, no wall clock — see
// alarm-rail.js's header invariant. These tests call the exported functions
// directly with hand-built view-models.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadRail() { return import(rendererUrl('screens/today/alarm-rail.js')); }

function vmWithDevices(devices) {
  return { integrity: { devices, engine: 'e1' } };
}

test('integrityState: 0 devices is awaiting, not an agreement claim', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([]));
  assert.equal(S.available, true);
  assert.equal(S.diverged, false);
  assert.equal(S.awaiting, true);
  assert.deepEqual(S.agreed, []);
  assert.equal(S.total, 0);
});

test('integrityState: 1 device up+hash is awaiting (nothing to agree with)', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([{ name: 'A', state: 'up', chip: 'h1' }]));
  assert.equal(S.diverged, false);
  assert.equal(S.awaiting, true);
  assert.deepEqual(S.agreed, []);
  assert.equal(S.total, 1);
});

test('integrityState: 1 device up+null chip is awaiting', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([{ name: 'A', state: 'up', chip: null }]));
  assert.equal(S.diverged, false);
  assert.equal(S.awaiting, true);
  assert.deepEqual(S.agreed, []);
});

test('integrityState: 1 device waiting is awaiting', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([{ name: 'A', state: 'waiting', chip: null }]));
  assert.equal(S.diverged, false);
  assert.equal(S.awaiting, true);
  assert.deepEqual(S.agreed, []);
});

test('integrityState: 2 up devices with equal hashes still agree (unchanged)', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: 'h1' },
  ]));
  assert.equal(S.diverged, false);
  assert.equal(S.awaiting, false);
  assert.equal(S.agreed.length, 2);
  assert.equal(S.total, 2);
});

test('integrityState: 2 up devices with unequal hashes still diverge (unchanged)', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: 'h2' },
  ]));
  assert.equal(S.diverged, true);
  assert.equal(S.awaiting, false);
  assert.deepEqual(S.agreed, []);
});

test('integrityState: THE FIX — one up+hash and one up+null is NOT "2 of 2 agree"', async () => {
  const { integrityState, integrityPillHTML } = await loadRail();
  const vm = vmWithDevices([
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: null },
  ]);
  const S = integrityState(vm);
  assert.equal(S.diverged, false, 'a single measured hash is not a divergence');
  assert.equal(S.awaiting, true, 'only one comparable hash exists — agreement was not measured');
  assert.deepEqual(S.agreed, [], 'no device may be counted as agreeing');
  assert.equal(S.total, 2);

  const pill = integrityPillHTML(vm);
  assert.ok(!pill.includes('2 of 2 devices agree'), 'must not claim agreement that was not measured');
  assert.ok(pill.includes('awaiting comparable evidence'));
});

test('integrityState: up+hash plus a waiting device makes no agreement claim', async () => {
  const { integrityState, integrityPillHTML } = await loadRail();
  const vm = vmWithDevices([
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'waiting', chip: null },
  ]);
  const S = integrityState(vm);
  assert.equal(S.diverged, false);
  assert.equal(S.awaiting, true);
  assert.deepEqual(S.agreed, []);

  const pill = integrityPillHTML(vm);
  assert.ok(!pill.includes('devices agree'));
});

test('integrityPillHTML: gated (unavailable) lane is unchanged', async () => {
  const { integrityPillHTML } = await loadRail();
  const pill = integrityPillHTML({ integrity: { gate: 'not-paired', devices: null, engine: null } });
  assert.ok(pill.includes('device integrity not reachable'));
});

test('integrityPillHTML: diverged renders no pill (the incident band owns it)', async () => {
  const { integrityPillHTML } = await loadRail();
  const vm = vmWithDevices([
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: 'h2' },
  ]);
  assert.equal(integrityPillHTML(vm), '');
});

// ═══ D-04 (Wave 2) — hash uniqueness is folded on case + whitespace ══════════
//
// The uniqueness filter compared raw chip strings, so two devices reporting
// the SAME hash in different case ('A1B2' / 'a1b2') or with stray surrounding
// whitespace read as two distinct hashes — i.e. an integrity INCIDENT, the
// loudest state on the Today screen, raised by a formatting difference. The
// fold is comparison-only: display still prints each device's raw chip.

const SKEW_ROWS = [
  ['case skew', 'A1B2', 'a1b2'],
  ['leading/trailing whitespace', 'h1', '  h1  '],
  ['both together', ' A1B2', 'a1b2 '],
  ['identical (control)', 'h1', 'h1'],
];

for (const [label, chipA, chipB] of SKEW_ROWS) {
  test(`integrityState: ${label} folds to ONE hash — agreement, never a divergence`, async () => {
    const { integrityState, integrityPillHTML } = await loadRail();
    const vm = vmWithDevices([
      { name: 'A', state: 'up', chip: chipA },
      { name: 'B', state: 'up', chip: chipB },
    ]);
    const S = integrityState(vm);
    assert.equal(S.diverged, false, `${label}: a formatting difference is not an integrity incident`);
    assert.equal(S.awaiting, false, `${label}: two comparable hashes were measured`);
    assert.equal(S.agreed.length, 2, `${label}: both devices count toward the agreement`);
    assert.ok(integrityPillHTML(vm).includes('2 of 2 devices agree'));
  });
}

test('integrityState: the fold is comparison-only — raw chips survive for display', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([
    { name: 'A', state: 'up', chip: ' A1B2 ' },
    { name: 'B', state: 'up', chip: 'a1b2' },
  ]));
  assert.deepEqual(S.agreed.map((d) => d.chip), [' A1B2 ', 'a1b2'],
    'no device record is rewritten by the comparison');
});

test('integrityState: a REAL divergence still diverges through the fold', async () => {
  const { integrityState } = await loadRail();
  const S = integrityState(vmWithDevices([
    { name: 'A', state: 'up', chip: 'A1B2' },
    { name: 'B', state: 'up', chip: 'ffff' },
  ]));
  assert.equal(S.diverged, true, 'normalisation must not swallow a genuine mismatch');
});

// ═══ D-01 (Wave 2) — the ⓘ popover reads the SAME decision as the pill ═══════
//
// The integrity ⓘ builder re-derived the PRE-F-05 predicate (filter
// state === 'up', print "N of N devices report the same findings hash"), so on
// an awaiting fixture the pill said "awaiting comparable evidence" while its
// own detail claimed a measured agreement. Both now read integrityState().

async function loadPop() {
  const mod = await import(rendererUrl('components/popover-content.js'));
  await import(rendererUrl('screens/today/pop-keys.js')); // registers 'integrity'
  return mod;
}

test('D-01: the integrity ⓘ on an AWAITING fixture no longer claims agreement', async () => {
  const { popContent } = await loadPop();
  const { integrityPillHTML } = await loadRail();
  // One device up with a hash, one up with none — F-05's canonical awaiting case.
  const ctx = { integrity: { devices: [
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: null },
  ], engine: 'e1' } };
  const html = popContent('integrity', ctx);
  assert.ok(html, 'the popover still opens');
  assert.doesNotMatch(html, /2 of 2 devices report the same findings hash/,
    'the pre-F-05 predicate is gone');
  assert.doesNotMatch(html, /devices report the same findings hash/,
    'no agreement of any count is claimed while agreement was not measured');
  assert.match(html, /has not been measured/, 'it names the unmeasured state instead');
  // The pill and its own detail now agree.
  assert.ok(integrityPillHTML(ctx).includes('awaiting comparable evidence'));
  // The per-device meta line is unchanged and still verbatim.
  assert.match(html, /A h1 · B not reported/);
  assert.match(html, /engine e1/);
});

test('D-01: the integrity ⓘ on a DIVERGED fixture names the divergence, not a count', async () => {
  const { popContent } = await loadPop();
  const html = popContent('integrity', { integrity: { devices: [
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: 'h2' },
  ], engine: 'e1' } });
  assert.match(html, /do not agree on today’s findings hash/);
  assert.doesNotMatch(html, /devices report the same findings hash/);
  assert.match(html, /A h1 · B h2/, 'the roster line is unchanged');
});

test('D-01: the integrity ⓘ on a genuine AGREEMENT still states the count', async () => {
  const { popContent } = await loadPop();
  const html = popContent('integrity', { integrity: { devices: [
    { name: 'A', state: 'up', chip: 'h1' },
    { name: 'B', state: 'up', chip: 'h1' },
  ], engine: 'e1' } });
  assert.match(html, /2 of 2 devices report the same findings hash/);
  assert.match(html, /A h1 · B h1/);
});
