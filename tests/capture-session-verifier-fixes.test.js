'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture rewrite — DORMANT DEFECTS found by the P3 verifiers (2026-08-17).
//
// Neither defect can fire against the checklist spec as it ships TODAY, which is
// exactly why they needed pinning: both are one ordinary spec edit away from
// becoming live, user-visible dishonesty, and neither would have been caught by
// any existing test.
//
//   1. getStatus() picked the "do this next" instruction from the first
//      unsatisfied REQUIRED item WITHOUT excluding ROLE_BLOCKED — even though
//      `percent` and the optional-item fallback both exclude it. A blocked role
//      is one the census PROVED has no endpoint, so no gesture can ever satisfy
//      it. The moment checklist-spec.js grows a required+blocked item, the panel
//      would instruct the user to perform an impossible action, forever.
//      (checklist-spec.js currently documents "must never be `required`" — that
//      is a convention, not an enforced invariant.)
//
//   2. _wsUnclassifiedCount() treated a PRESENT-BUT-EMPTY `wsUnclassified`
//      container as authoritative and returned 0, short-circuiting the
//      `_domIssues` fallback. A shaper that records unclassified frames as
//      _domIssues while also exposing an (empty) counter would have its
//      degradation signal silently swallowed — the run would report itself
//      clean.
//
// Both assertions fail if the corresponding fix is reverted.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const { CaptureRun } = require('../electron/capture/capture-session');
const {
  ROLE_MISSING,
  ROLE_BLOCKED,
  ROLE_SATISFIED,
} = require('../electron/internal-tier/observer/capture-session');

/**
 * A checklist state in the shape getStatus() consumes. The live spec has no
 * required+blocked item, so the hypothetical is injected here rather than by
 * editing checklist-spec.js (which is Wave D's file and whose own invariant is
 * the thing under test).
 */
function stubChecklist(items) {
  return {
    items,
    canImport: false,
    complete: false,
    requiredPercent: 0,
    requiredTotal: items.filter((i) => i.required && i.state !== ROLE_BLOCKED).length,
    requiredSatisfied: 0,
    requiredPartial: 0,
  };
}

function item(role, over = {}) {
  return {
    role,
    label: role,
    required: true,
    satisfied: false,
    hint: `hint-for-${role}`,
    state: ROLE_MISSING,
    observed: null,
    expected: null,
    source: null,
    blocked: null,
    coverageFraction: null,
    unknownDenominator: false,
    ...over,
  };
}

// ── Defect 1: a required BLOCKED role must never become the next instruction ──

test('a required-but-BLOCKED role never becomes the "do this next" instruction', () => {
  const run = new CaptureRun('spotify', { accountId: 'acc-1', runId: 'run-1' });

  // Hypothetical future spec: a REQUIRED role the census proved is unreachable,
  // ordered BEFORE a required role the user can actually satisfy.
  const blocked = item('streamSources', {
    state: ROLE_BLOCKED,
    blocked: 'census: no endpoint serves this',
    hint: 'Open the Stream Sources tab',
  });
  const reachable = item('audience', { hint: 'Open the Audience tab' });
  run._session.getState = () => stubChecklist([blocked, reachable]);

  const st = run.getStatus();

  assert.equal(
    st.instruction,
    'Open the Audience tab',
    'the instruction must skip the blocked role and name a gesture that can actually succeed',
  );
  assert.notEqual(
    st.instruction,
    'Open the Stream Sources tab',
    'instructing the user to satisfy a role the census proved unreachable is the defect',
  );

  // The blocked role is still SURFACED — excluded from the instruction is not
  // the same as hidden. It must stay visible with its reason.
  assert.deepEqual(st.blockedSteps, ['streamSources']);
  const step = st.steps.find((s) => s.role === 'streamSources');
  assert.equal(step.state, ROLE_BLOCKED);
  assert.equal(step.blocked, 'census: no endpoint serves this');

  // …and it must not hold the progress bar down: percent counts non-blocked only.
  assert.equal(st.stepsTotal, 1, 'the blocked role is excluded from the denominator');
});

test('a required BLOCKED role that is the ONLY unsatisfied item yields the all-done instruction', () => {
  const run = new CaptureRun('spotify', { accountId: 'acc-1', runId: 'run-1' });

  run._session.getState = () => stubChecklist([
    item('streamSources', {
      state: ROLE_BLOCKED,
      blocked: 'census: no endpoint serves this',
      hint: 'Open the Stream Sources tab',
    }),
    item('audience', { satisfied: true, state: ROLE_SATISFIED, hint: null }),
  ]);

  const st = run.getStatus();
  assert.match(
    st.instruction,
    /All steps captured/,
    'with only a blocked role outstanding the run is done, not stuck on an impossible step',
  );
});

// ── Defect 2: an empty container must not mask the _domIssues signal ──────────

test('an EMPTY wsUnclassified container falls through to _domIssues instead of reporting 0', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['songList', 'activityBlocks'] });

  // The shaper exposes its dedicated counter — but it is empty, because this
  // shaper records unclassified collections as _domIssues instead.
  run._state.wsUnclassified = new Map();
  run._state._domIssues.push(
    { type: 'submithub_ws_unclassified', collection: 'x', fields: ['a', 'b'] },
    { type: 'submithub_ws_unclassified', collection: 'y', fields: ['c'] },
    { type: 'submithub_dom_stale', collection: 'z' }, // unrelated issue: not counted
  );

  const st = run.getStatus();

  assert.equal(
    st.degraded.detail.unclassifiedFrames,
    2,
    'the _domIssues count must surface; an empty Map is not evidence of "none"',
  );
  assert.equal(st.degraded.is, true, 'the run must announce that it is degraded');
  assert.ok(st.degraded.reasons.includes('unclassified-frames'), `reasons: ${st.degraded.reasons}`);

  // The unclassified collections still satisfied nothing.
  assert.equal(st.steps.filter((s) => s.state === ROLE_SATISFIED).length, 2);
});

test('a NON-EMPTY wsUnclassified container still wins outright over _domIssues', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['songList'] });

  run._state.wsUnclassified = new Map([['collA', 1], ['collB', 1], ['collC', 1]]);
  run._state._domIssues.push({ type: 'submithub_ws_unclassified', collection: 'x' });

  assert.equal(
    run.getStatus().degraded.detail.unclassifiedFrames,
    3,
    'the direct counter is authoritative when it actually counted something',
  );
});

test('no unclassified signal from either source reports a clean run', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['songList', 'activityBlocks'] });
  run._state.wsUnclassified = new Map();

  const st = run.getStatus();
  assert.ok(
    !st.degraded.reasons.includes('unclassified-frames'),
    'an empty container plus no _domIssues is genuinely zero — the fallback must not invent a reason',
  );
});
