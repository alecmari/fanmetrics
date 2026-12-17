'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture rewrite Wave A — SESSION HONESTY (spec §3: CAP-40 / CAP-41 / CAP-9/10)
//
// The defect these tests pin: the old predicate counted a role as done the
// moment it was observed ONCE, and surfaced canImport from the same number. A
// run that read 3 of 73 Groover rows reported itself complete and importable,
// and a run with shaper errors was indistinguishable from a clean one.
//
// The three claims under test:
//   CAP-40  a role is missing | partial | satisfied, and `complete` is a
//           different question from `canImport`.
//   CAP-41  every role exposes { observed, expected, source }; an unknown
//           denominator says so rather than implying completeness.
//   CAP-9/10  a run that imported with unsatisfied roles / shaper errors /
//           unclassified frames reports `degraded.is: true` with reasons.
//
// Every assertion below fails if the corresponding fix is reverted: each one
// checks a value the OLD code could not produce.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const { CaptureRun } = require('../electron/capture/capture-session');
const {
  CaptureSession,
  ROLE_MISSING,
  ROLE_PARTIAL,
  ROLE_SATISFIED,
  ROLE_BLOCKED,
} = require('../electron/internal-tier/observer/capture-session');

/** Look one step up out of the status DTO. */
function step(status, role) {
  const s = status.steps.find((i) => i.role === role);
  assert.ok(s, `status must expose a step for "${role}"`);
  return s;
}

// ── CAP-40: three states, and complete ≠ canImport ───────────────────────────

test('CAP-40: a partial required role reports complete:false + degraded.is:true while canImport may be true', () => {
  const run = new CaptureRun('groover', { accountId: 'acc-1', runId: 'run-1' });

  // Every required role observed — so the OLD predicate says "done, 100%".
  run._applyResult({ roles: ['bandStats', 'tracks'] });
  // …but the response feed only produced 3 of the 73 rows the API declared.
  run._applyResult({
    roles: ['responseFeed'],
    coverage: { responseFeed: { observed: 3, expected: 73, source: 'api' } },
  });

  const st = run.getStatus();

  // canImport is a PERMISSION and stays true: there IS enough to write.
  assert.equal(st.canImport, true, 'all required roles were observed, so import is permitted');
  // complete is a CLAIM and must be false: not everything asked for arrived.
  assert.equal(st.complete, false, 'a partial required role can never report complete');
  assert.equal(st.degraded.is, true, 'the run must announce that it is degraded');
  assert.ok(st.degraded.reasons.includes('partial-roles'), `reasons: ${st.degraded.reasons}`);
  assert.deepEqual(st.degraded.detail.partialRoles, ['responseFeed']);
  assert.deepEqual(st.partialSteps, ['responseFeed']);

  const feed = step(st, 'responseFeed');
  assert.equal(feed.state, ROLE_PARTIAL, '3 of 73 is partial, not satisfied');
  assert.equal(feed.done, true, 'the legacy boolean field keeps its old meaning (observed)');
  assert.equal(feed.observed, 3);
  assert.equal(feed.expected, 73);
  assert.equal(feed.source, 'api');
  assert.match(feed.label, /3 of 73/, 'the label reads "N of M", not a bare tick');

  // Honest percent is computed over REQUIRED roles with partial counting as its
  // own coverage fraction — it cannot reach 100 while a role is short.
  assert.ok(st.completeness.percent < 100, `required-only percent was ${st.completeness.percent}`);
  assert.equal(st.completeness.requiredTotal, 3);
  assert.equal(st.completeness.requiredSatisfied, 2);
  assert.equal(st.completeness.requiredPartial, 1);
});

test('CAP-40: the same run reaches complete:true once the shortfall is closed', () => {
  const run = new CaptureRun('groover', { accountId: 'acc-1', runId: 'run-1' });
  run._applyResult({ roles: ['bandStats', 'tracks'] });
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 3, expected: 73, source: 'api' } } });
  assert.equal(run.getStatus().complete, false);

  // The user keeps scrolling; the union of observed offsets reaches the count.
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 73, expected: 73, source: 'api' } } });

  const st = run.getStatus();
  assert.equal(st.complete, true, 'observed >= expected on every required role');
  assert.equal(step(st, 'responseFeed').state, ROLE_SATISFIED);
  assert.equal(st.completeness.percent, 100);
  assert.deepEqual(st.partialSteps, []);
  assert.equal(st.degraded.is, false, 'a clean run is NOT degraded');
  assert.deepEqual(st.degraded.reasons, []);
});

test('CAP-40: observed coverage only ever moves forward (a later smaller poll cannot un-satisfy)', () => {
  const run = new CaptureRun('groover', { accountId: 'acc-1', runId: 'run-1' });
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 73, expected: 73 } } });
  // A subsequent DOM poll of a freshly re-rendered page sees only 5 cards.
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 5, expected: 73 } } });
  assert.equal(step(run.getStatus(), 'responseFeed').observed, 73, 'observed is a high-water mark');
});

test('CAP-40: a run with nothing observed is all-missing, not-complete, not-importable', () => {
  const run = new CaptureRun('groover', { accountId: 'acc-1', runId: 'run-1' });
  const st = run.getStatus();
  assert.equal(st.complete, false);
  assert.equal(st.canImport, false);
  assert.equal(st.completeness.percent, 0);
  for (const s of st.steps) {
    assert.equal(s.state, ROLE_MISSING, `${s.role} must start missing`);
    assert.equal(s.observed, null);
    assert.equal(s.expected, null);
  }
  // An empty run has no partial roles, so it is not "degraded" — it is just empty.
  assert.equal(st.degraded.is, false);
});

// ── CAP-41: the generic denominator, including honest "unknown" ──────────────

test('CAP-41: EVERY role in the status DTO exposes { observed, expected, source }', () => {
  for (const platform of ['spotify', 'apple', 'amazon', 'pandora', 'groover', 'dailyplaylists', 'submithub']) {
    const run = new CaptureRun(platform, { accountId: 'a', runId: 'r' });
    const st = run.getStatus();
    assert.ok(st.steps.length > 0, `${platform} has checklist steps`);
    for (const s of st.steps) {
      for (const field of ['observed', 'expected', 'source', 'state']) {
        assert.ok(Object.prototype.hasOwnProperty.call(s, field),
          `${platform}/${s.role} must expose "${field}"`);
      }
      assert.ok(['missing', 'partial', 'satisfied', 'blocked'].includes(s.state),
        `${platform}/${s.role} has an unknown state "${s.state}"`);
    }
    // The generic field replaced the Groover-only special case.
    assert.equal(st.counts.responseFeedCardCount, undefined,
      'the platform-specific denominator field is gone in favour of the per-role one');
  }
});

test('CAP-41: "observed 0 of M" is preserved as a distinct state from "never read"', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 0, expected: 12, source: 'api' } } });
  const feed = step(run.getStatus(), 'responseFeed');
  assert.equal(feed.observed, 0, 'zero read is a real, reported number');
  assert.equal(feed.expected, 12);
  assert.equal(feed.state, ROLE_PARTIAL, 'read-zero-of-twelve is not satisfied');
  assert.match(feed.label, /0 of 12/);
});

test('CAP-41: an unknown denominator says so and never implies completeness', () => {
  const session = new CaptureSession('dailyplaylists', 'a');
  // A 'denominator' role observed with no total available (DP's unpaginated
  // submissions query with no dashboardAnalytics response yet).
  const item = { role: 'detailRows', label: 'Detail rows', required: true, hint: 'h',
    satisfy: { kind: 'denominator', denominatorFrom: 'api' } };
  session.observe('detailRows', true);
  const ev = session._evaluateRole(item);
  assert.equal(ev.state, ROLE_PARTIAL, 'unknown denominator can never be satisfied');
  assert.equal(ev.expected, null, 'expected stays null — never faked into a number');
  assert.equal(ev.unknownDenominator, true);
  assert.equal(ev.coverageFraction, 0, 'an unknown denominator contributes 0, not 1');

  // Once the denominator arrives and is met, the role satisfies.
  session.observeCoverage('detailRows', { observed: 40, expected: 40, source: 'api' });
  assert.equal(session._evaluateRole(item).state, ROLE_SATISFIED);
});

test('CAP-41: source merges to "both" when two lanes satisfy one role (SubmitHub ws + dom)', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['songList'], coverage: { songList: { observed: 4, source: 'dom' } } });
  assert.equal(step(run.getStatus(), 'songList').source, 'dom');
  run._applyResult({ roles: ['songList'], coverage: { songList: { observed: 6, source: 'ws' } } });
  const s = step(run.getStatus(), 'songList');
  assert.equal(s.source, 'both', 'a role satisfied by both lanes reports both');
  assert.equal(s.observed, 6, 'rows merge rather than fork');
});

// ── Multi-part roles (windows / all-of) ─────────────────────────────────────

test('role states: a windows role is partial until every declared window lands', () => {
  const session = new CaptureSession('pandora', 'a');
  const item = { role: 'time-series', label: 'Time series', required: true, hint: 'h',
    satisfy: { kind: 'windows', windows: ['l28', 'l90', 'l365', 'quarter', 'ytd'] } };

  assert.equal(session._evaluateRole(item).state, ROLE_MISSING);

  session.observe('time-series', true);
  session.observeCoverage('time-series', { parts: ['l28', 'l90'] });
  let ev = session._evaluateRole(item);
  assert.equal(ev.state, ROLE_PARTIAL, '2 of 5 windows is partial');
  assert.equal(ev.observed, 2);
  assert.equal(ev.expected, 5);
  assert.equal(ev.coverageFraction, 2 / 5);

  session.observeCoverage('time-series', { parts: ['l365', 'quarter', 'ytd'] });
  ev = session._evaluateRole(item);
  assert.equal(ev.state, ROLE_SATISFIED);
  assert.equal(ev.coverageFraction, 1);
});

test('role states: an all-of role (Spotify song-geo) needs all three sub-observations', () => {
  const session = new CaptureSession('spotify', 'a');
  const item = { role: 'song-geo', label: 'Per-song geography', required: false, hint: 'h',
    satisfy: { kind: 'all-of', parts: ['country', 'city', 'timeline'] } };

  session.observeCoverage('song-geo', { parts: ['country', 'city'] });
  assert.equal(session._evaluateRole(item).state, ROLE_PARTIAL, 'two of three ⇒ partial');
  session.observeCoverage('song-geo', { parts: ['timeline'] });
  assert.equal(session._evaluateRole(item).state, ROLE_SATISFIED);
});

test('role states: a blocked role is excluded from completeness entirely', () => {
  const session = new CaptureSession('spotify', 'a');
  const item = { role: 'stream-sources', label: 'Source of streams', required: true, hint: 'h',
    blocked: 'no endpoint observed in census' };
  const ev = session._evaluateRole(item);
  assert.equal(ev.state, ROLE_BLOCKED);
  assert.equal(ev.blocked, 'no endpoint observed in census');
  assert.equal(ev.coverageFraction, 0, 'blocked contributes nothing — it is filtered out, not counted');
});

// ── CAP-9/10: the degraded dimension ─────────────────────────────────────────

test('CAP-9/10: shaper errors degrade a run that is otherwise complete', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  run._applyResult({
    roles: ['bandStats', 'tracks', 'responseFeed'],
    coverage: { responseFeed: { observed: 73, expected: 73, source: 'api' } },
  });
  assert.equal(run.getStatus().complete, true,
    'sanity: presence roles are satisfied and responseFeed reached its declared total');
  assert.equal(run.getStatus().degraded.is, false);

  // A shaper throw is counted (the existing CAP-4 counter) and now also
  // degrades the run instead of hiding behind a green checklist.
  run._shaper = { shape() { throw new Error('parse blew up'); } };
  run.handleResponse({ url: 'https://groover.co/core/submission/submissions/', json: {} });

  const st = run.getStatus();
  assert.equal(st.complete, true, 'roles are still all satisfied');
  assert.equal(st.degraded.is, true, 'but the run is NOT clean');
  assert.ok(st.degraded.reasons.includes('shaper-errors'));
  assert.equal(st.degraded.detail.shaperErrors, 1);
  assert.equal(st.counts.shaperErrors, 1);
});

test('CAP-9/10: unclassified WS collections degrade the run and are never guessed into a role', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['songList', 'activityBlocks'] });
  assert.equal(run.getStatus().degraded.is, false);

  // The shaper saw a DDP collection its field-shape test could not classify.
  run._state._domIssues.push({ type: 'submithub_ws_unclassified', collection: 'x', fields: ['a', 'b'] });

  const st = run.getStatus();
  assert.equal(st.degraded.is, true);
  assert.ok(st.degraded.reasons.includes('unclassified-frames'));
  assert.equal(st.degraded.detail.unclassifiedFrames, 1);
  // The unclassified collection satisfied nothing.
  assert.equal(st.steps.filter((s) => s.state === ROLE_SATISFIED).length, 2);
});

test('CAP-9/10: observer-reported caps and shaper-reported reasons reach the DTO', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.noteDegraded('frame-cap', { limit: 5000 });
  run._applyResult({ roles: ['songList'], degraded: ['unknown-window'] });

  const st = run.getStatus();
  assert.equal(st.degraded.is, true);
  assert.ok(st.degraded.reasons.includes('frame-cap'), 'the observer cap surfaces as a reason');
  assert.ok(st.degraded.reasons.includes('unknown-window'), 'a shaper may report its own reason');
  assert.deepEqual(st.degraded.detail['frame-cap'], { limit: 5000 });
});

test('CAP-9/10: degraded survives import — an imported run still says it was degraded', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['bandStats', 'tracks'] });
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 3, expected: 73, source: 'api' } } });
  run.markImported({ ok: true, imported: 3 });

  const st = run.getStatus();
  assert.equal(st.state, 'imported', 'a degraded run DOES import');
  assert.equal(st.complete, false, 'and it keeps saying it was not complete');
  assert.equal(st.degraded.is, true);
});

// ── §7 dual-emit: the payload keeps its legacy shape ─────────────────────────

test('§7 dual-emit: incompleteSteps keeps its legacy meaning; partialSteps + degraded ride alongside', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  run._applyResult({ roles: ['bandStats', 'tracks'] });
  run._applyResult({ roles: ['responseFeed'], coverage: { responseFeed: { observed: 3, expected: 73, source: 'api' } } });
  run._shaper = { buildPayload: () => ({ platform: 'groover', rows: [] }) };

  const p = run.buildPayload();
  assert.equal(p.source_origin, 'passive', 'legacy tagging unchanged');
  // responseFeed WAS observed, so it is not "incomplete" under the legacy
  // predicate — that field's meaning is untouched.
  assert.ok(!p.incompleteSteps.includes('responseFeed'));
  assert.ok(p.incompleteSteps.includes('campaigns'), 'unobserved optional roles still listed');
  // The honest record is a new sibling key the current ingest ignores.
  assert.deepEqual(p.partialSteps, ['responseFeed']);
  assert.equal(p.degraded.is, true);
  assert.ok(p.degraded.reasons.includes('partial-roles'));
});

test('§7 dual-emit: a clean run carries no partialSteps and no degraded key', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  run._applyResult({
    roles: ['bandStats', 'tracks', 'campaigns', 'responseFeed', 'submissionDetail', 'perTrackView'],
    coverage: { responseFeed: { observed: 73, expected: 73, source: 'api' } },
  });
  run._shaper = { buildPayload: () => ({ platform: 'groover' }) };
  const p = run.buildPayload();
  assert.ok(!('incompleteSteps' in p));
  assert.ok(!('partialSteps' in p), 'no partial roles ⇒ no key at all');
  assert.ok(!('degraded' in p), 'a clean run adds nothing');
});

// ── §5 hand-off: WS frames go through the same error discipline ─────────────

test('§5: handleWsFrame delegates to shaper.wsFrame and counts throws as shaper errors', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  const seen = [];

  run._shaper = { wsFrame: (text) => { seen.push(text); return { roles: ['songList'] }; } };
  assert.equal(run.handleWsFrame('a["{\\"msg\\":\\"added\\"}"]'), true);
  assert.deepEqual(seen, ['a["{\\"msg\\":\\"added\\"}"]']);
  assert.equal(step(run.getStatus(), 'songList').state, ROLE_SATISFIED);
  assert.equal(run.getStatus().counts.wsFrames, 1);

  run._shaper = { wsFrame: () => { throw new Error('decode failed'); } };
  assert.equal(run.handleWsFrame('a["garbage"]'), false, 'a throw is absorbed, not propagated');
  const st = run.getStatus();
  assert.equal(st.counts.shaperErrors, 1);
  assert.equal(st.counts.wsFrameErrors, 1);
  assert.ok(st.degraded.reasons.includes('shaper-errors'));
});

test('§5: a shaper with no wsFrame entry point ignores frames entirely', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  assert.equal(typeof run._shaper.wsFrame, 'undefined', 'sanity: groover has no WS lane');
  assert.equal(run.handleWsFrame('a["{}"]'), false);
  assert.equal(run.getStatus().counts.shaperErrors, 0, 'not a parse error — just not this shaper\'s lane');
});

test('§5: frames are ignored once the run is no longer running', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run._shaper = { wsFrame: () => { throw new Error('must not be called'); } };
  run.close();
  assert.equal(run.handleWsFrame('a["{}"]'), false);
  assert.equal(run.getStatus().counts.shaperErrors, 0);
});
