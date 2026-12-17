'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// PORT PHASE 2b — UNIT CAP-DTO: the extended capture status DTO.
//
// The defect these tests pin: the observer already computed a per-role
// `coverageFraction` and the checklist spec already declared a `satisfy`
// descriptor ({kind, windows|parts}), but BOTH were dropped at the DTO edge in
// CaptureRun.getStatus(). The panel therefore had to re-derive a progress ratio
// from observed/expected — impossible for a role whose denominator is unknown —
// and could not name WHICH windows were still missing.
//
// Three more honesty gaps closed here:
//   • A332  the DTO published ONE denominator (`stepsTotal`, non-blocked only)
//           while the panel LISTS every item including blocked ones, so "3 of 6"
//           appeared over an 8-row list. Both denominators are now explicit.
//   • counts.wsUnclassified — already fed `degraded.detail`, but the panel had
//           to parse a reason list to show the quality trio.
//   • A351  `updatedAt` — the "as of HH:MM" stamp, set when state last changed.
//
// PASS-THROUGH ONLY: every field asserted below is a value the run or its spec
// already held. No new observation, no new collection, no contract change.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const { CaptureRun } = require('../electron/capture/capture-session');
const { getSpec } = require('../electron/internal-tier/observer/checklist-spec');
const {
  ROLE_PARTIAL,
  ROLE_SATISFIED,
  ROLE_BLOCKED,
} = require('../electron/internal-tier/observer/capture-session');

function step(status, role) {
  const s = status.steps.find((i) => i.role === role);
  assert.ok(s, `status must expose a step for "${role}"`);
  return s;
}

// ── satisfy descriptor pass-through ──────────────────────────────────────────

test('CAP-DTO: every step carries the spec satisfy descriptor {kind, parts}', () => {
  const run = new CaptureRun('spotify', { accountId: 'acc-1', runId: 'run-1' });
  const st = run.getStatus();

  for (const s of st.steps) {
    assert.ok(s.satisfy && typeof s.satisfy === 'object', `${s.role} must carry satisfy`);
    assert.ok(
      ['presence', 'windows', 'denominator', 'all-of'].includes(s.satisfy.kind),
      `${s.role} satisfy.kind was ${s.satisfy.kind}`,
    );
    assert.ok(s.satisfy.parts === null || Array.isArray(s.satisfy.parts));
  }

  // Spotify's song-geo is the canonical all-of role: three named sub-parts.
  const geo = step(st, 'song-geo');
  assert.equal(geo.satisfy.kind, 'all-of');
  assert.deepEqual(geo.satisfy.parts, ['country', 'city', 'timeline']);

  // A presence role declares no parts — null, never a fabricated empty list
  // that would read as "zero parts required".
  const home = step(st, 'home-metrics');
  assert.equal(home.satisfy.kind, 'presence');
  assert.equal(home.satisfy.parts, null);
});

test('CAP-DTO: satisfy.parts is a copy — a panel cannot mutate the spec through the DTO', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const geo = step(run.getStatus(), 'song-geo');
  geo.satisfy.parts.push('POISON');
  const again = step(run.getStatus(), 'song-geo');
  assert.deepEqual(again.satisfy.parts, ['country', 'city', 'timeline']);
  const specItem = getSpec('spotify').items.find((i) => i.role === 'song-geo');
  assert.deepEqual(specItem.satisfy.parts, ['country', 'city', 'timeline']);
});

test('CAP-DTO: windows roles publish their window labels so the panel can name what is missing', () => {
  for (const platform of ['amazon', 'pandora']) {
    const run = new CaptureRun(platform, { accountId: 'acc-1', runId: 'run-1' });
    const st = run.getStatus();
    const windowed = st.steps.filter((s) => s.satisfy.kind === 'windows');
    assert.ok(windowed.length > 0, `${platform} declares windows roles`);
    for (const s of windowed) {
      assert.ok(Array.isArray(s.satisfy.parts) && s.satisfy.parts.length > 0,
        `${platform}/${s.role} must name its required windows`);
    }
  }

  // The exact window vocabulary the panel renders as named chips.
  const pandora = new CaptureRun('pandora', { accountId: 'a', runId: 'r' });
  const ts = step(pandora.getStatus(), 'time-series');
  assert.deepEqual(ts.satisfy.parts, ['l28', 'l90', 'l365', 'quarter', 'ytd']);
});

// ── coverageFraction pass-through ────────────────────────────────────────────

test('CAP-DTO: coverageFraction reaches the DTO for partial, satisfied and blocked roles', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });

  // 2 of the 3 all-of parts observed → the observer computes 2/3.
  run._applyResult({
    roles: ['song-geo'],
    coverage: { 'song-geo': { parts: ['country', 'city'], source: 'api' } },
  });
  run._applyResult({ roles: ['home-metrics'] });

  const st = run.getStatus();

  const geo = step(st, 'song-geo');
  assert.equal(geo.state, ROLE_PARTIAL);
  assert.equal(geo.observed, 2);
  assert.equal(geo.expected, 3);
  assert.ok(Math.abs(geo.coverageFraction - 2 / 3) < 1e-9,
    `coverageFraction was ${geo.coverageFraction}`);

  const home = step(st, 'home-metrics');
  assert.equal(home.state, ROLE_SATISFIED);
  assert.equal(home.coverageFraction, 1);

  // Untouched presence role: honest zero, not undefined.
  const untouched = st.steps.find((s) => s.state === 'missing');
  assert.ok(untouched, 'at least one role is still missing');
  assert.equal(untouched.coverageFraction, 0);

  // Blocked roles report 0 and are never nagged about.
  const blocked = st.steps.filter((s) => s.state === ROLE_BLOCKED);
  assert.ok(blocked.length > 0, 'spotify declares blocked roles');
  for (const b of blocked) assert.equal(b.coverageFraction, 0);
});

test('CAP-DTO: coverageFraction survives an unknown denominator as an honest 0', () => {
  const run = new CaptureRun('groover', { accountId: 'a', runId: 'r' });
  run._applyResult({
    roles: ['responseFeed'],
    coverage: { responseFeed: { observed: 5, source: 'dom' } }, // no expected
  });
  const feed = step(run.getStatus(), 'responseFeed');
  assert.equal(feed.unknownDenominator, true);
  assert.equal(feed.expected, null, 'unknown denominator is null, never a faked number');
  assert.equal(feed.coverageFraction, 0, 'no denominator ⇒ no claimable fraction');
});

// ── A332: both denominators, explicitly ──────────────────────────────────────

test('A332: the DTO publishes nonBlockedTotal AND listedTotal so the UI can be honest', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const st = run.getStatus();

  assert.equal(st.nonBlockedTotal, st.stepsTotal,
    'nonBlockedTotal is the legacy stepsTotal under a name that says what it counts');
  assert.equal(st.listedTotal, st.steps.length,
    'listedTotal must equal the number of rows the panel actually draws');
  assert.equal(st.blockedTotal, st.listedTotal - st.nonBlockedTotal);
  assert.equal(st.blockedTotal, st.blockedSteps.length);

  // The mismatch A332 named is real for this platform — the fix is that both
  // numbers are now published rather than one being inferred from the other.
  assert.ok(st.listedTotal > st.nonBlockedTotal,
    'spotify lists blocked roles the legacy denominator excludes');
});

// ── counts: the quality trio ─────────────────────────────────────────────────

test('CAP-DTO: counts carries the quality trio (shaperErrors / wsFrames / wsUnclassified)', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  let st = run.getStatus();
  assert.equal(st.counts.shaperErrors, 0);
  assert.equal(st.counts.wsFrames, 0);
  assert.equal(st.counts.wsFrameErrors, 0);
  assert.equal(st.counts.wsUnclassified, 0);

  // A shaper throw is counted, not swallowed.
  const realShape = run._shaper.shape;
  run._shaper = Object.assign(Object.create(Object.getPrototypeOf(run._shaper) || Object.prototype), run._shaper, {
    shape() { throw new Error('parse blew up'); },
  });
  run.handleResponse({ url: 'https://example.test/x', json: {} });
  run._shaper.shape = realShape;

  // Unclassified WS collections are a degradation signal the panel must show.
  run._state.wsUnclassified = 4;

  st = run.getStatus();
  assert.equal(st.counts.shaperErrors, 1);
  assert.equal(st.counts.wsUnclassified, 4,
    'counts.wsUnclassified mirrors degraded.detail.unclassifiedFrames');
  assert.equal(st.degraded.detail.unclassifiedFrames, 4);
  assert.ok(st.degraded.reasons.includes('unclassified-frames'));
});

// ── A351: the session clock ──────────────────────────────────────────────────

test('A351: updatedAt starts at startedAt and advances only when state changes', async () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const first = run.getStatus();
  assert.equal(first.updatedAt, first.startedAt,
    'a run that has not moved is "as of" its start');

  await new Promise((r) => setTimeout(r, 5));
  const idle = run.getStatus();
  assert.equal(idle.updatedAt, first.updatedAt,
    'getStatus() must NOT read the clock — otherwise "as of" lies about freshness');

  run._applyResult({ roles: ['home-metrics'] });
  const moved = run.getStatus();
  assert.ok(Date.parse(moved.updatedAt) >= Date.parse(first.updatedAt));
  assert.notEqual(moved.updatedAt, first.updatedAt, 'a state change restamps the clock');
  assert.ok(!Number.isNaN(Date.parse(moved.updatedAt)), 'updatedAt is a parseable ISO stamp');
});

test('A351: the pushed status carries its own updatedAt', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const seen = [];
  run.onStatus((s) => seen.push(s.updatedAt));
  run._applyResult({ roles: ['home-metrics'] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0], run.getStatus().updatedAt,
    'the DTO the panel received is stamped with the change it describes');
});

// ── A338: the sanitized page token ───────────────────────────────────────────

test('A338: _pageToken keeps scheme://host/path and drops query, hash and userinfo', () => {
  // capture-host requires electron at load; the sanitizer itself is pure, and
  // the module-level require only needs the electron stub the suite provides.
  let _pageToken;
  try {
    ({ _pageToken } = require('../electron/capture/capture-host'));
  } catch (err) {
    assert.fail(`capture-host must load for the page-token hook: ${err.message}`);
  }

  assert.equal(
    _pageToken('https://artists.spotify.com/c/artist/abc123/music/releases?token=SECRET#frag'),
    'https://artists.spotify.com/c/artist/abc123/music/releases',
  );
  assert.equal(
    _pageToken('https://user:pw@music.apple.com/ui/measure/artist/ami?code=SECRET'),
    'https://music.apple.com/ui/measure/artist/ami',
  );
  assert.equal(_pageToken(''), null);
  assert.equal(_pageToken(null), null);
  assert.equal(_pageToken('not a url'), null);
  assert.equal(_pageToken('file:///etc/passwd'), null, 'non-http schemes are not UI context');
  assert.equal(_pageToken('data:text/html,<b>x</b>'), null);

  // No secret survives the sanitizer.
  const token = _pageToken('https://x.test/a/b?access_token=abcdef&code=zzz#s=1');
  assert.ok(!/abcdef|zzz|access_token|code=/.test(token), `token leaked: ${token}`);
});

test('A348: the capture panel rail is at least the mockup minimum of 372px', () => {
  const { PANEL_WIDTH } = require('../electron/capture/capture-host');
  assert.ok(PANEL_WIDTH >= 372, `PANEL_WIDTH was ${PANEL_WIDTH}`);
});

// ── Sample DTO (evidence) ────────────────────────────────────────────────────

test('CAP-DTO: printed sample of the extended DTO', () => {
  const run = new CaptureRun('spotify', { accountId: 'acc-sample', runId: 'run-sample' });
  run._applyResult({ roles: ['home-metrics'] });
  run._applyResult({
    roles: ['song-geo'],
    coverage: { 'song-geo': { parts: ['country', 'city'], source: 'api' } },
  });
  const st = run.getStatus();
  const sample = {
    runId: st.runId,
    platform: st.platform,
    state: st.state,
    startedAt: st.startedAt,
    updatedAt: st.updatedAt,
    percent: st.percent,
    stepsDone: st.stepsDone,
    stepsTotal: st.stepsTotal,
    nonBlockedTotal: st.nonBlockedTotal,
    listedTotal: st.listedTotal,
    blockedTotal: st.blockedTotal,
    completeness: st.completeness,
    counts: st.counts,
    degraded: { is: st.degraded.is, reasons: st.degraded.reasons },
    sampleSteps: [
      step(st, 'home-metrics'),
      step(st, 'song-geo'),
      st.steps.find((s) => s.state === ROLE_BLOCKED),
    ],
  };
  console.log('\n───── SAMPLE EXTENDED CAPTURE STATUS DTO ─────\n'
    + JSON.stringify(sample, null, 2) + '\n──────────────────────────────────────────────\n');
  assert.ok(sample.sampleSteps.every((s) => s && 'coverageFraction' in s && 'satisfy' in s));
});
