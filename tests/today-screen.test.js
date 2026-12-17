'use strict';

// today-screen.test.js — V5 Today: THE CUSTOMIZABLE WIDGET BOARD.
//
// U-91 (W4, U20-SWAP-RECIPE.md §5 — THE TODAY SWAP), TRANSCRIBED AT EQUAL
// STRENGTH. This file used to pin the briefing Today (three sub-tabs — Signals
// / Briefing / Goals — hosted in a topbar subbar, one composed loadTodayVM()
// view-model). U-90 DELETES that whole surface (renderTodayView, subbar(),
// SECTIONS/DEFAULT_SECTION, signals.js/briefing.js/goals.js, loadTodayVM) and
// replaces it with the customizable widget board at the same 'today' route.
//
// The board's own populated-fixture render (masthead kicker, status pills,
// editing-mode toggle, board density, the `data-island="today-board"` seam)
// is ALREADY pinned by tests/screen-ctx-contract.test.js's test (f) — this
// file does not duplicate that sweep. What it covers instead:
//
//   1. adapters/today-adapter.js's loadTodayBoardVM() — the PAGE CHROME vm
//      (roster, dataset date, workspaceName, the UNGRADED_FINDINGS shape, the
//      integrity gate ladder, the advisory day-gap computation) — the direct
//      replacement for loadTodayVM's honest-states coverage.
//   2. view.js's boardKickerText()/advisoryPillHTML() — the exact-text pins
//      the kicker's honesty clauses depend on.
//   3. renderTodayBoardPage()'s own two branches (no-artist-workspace honest
//      empty vs a populated page) from THIS file's own angle — a minimal
//      direct check, not a re-run of test (f)'s full sweep.
//   4. handlers.js's route-scoped board verbs NOT already exercised by test
//      (f) — add/remove a widget, the chrome/tinted-theme knob — proving the
//      18-verb vocabulary mutates real BOARD state, not just the DOM.
//   5. The GLOBAL actions that survived the swap (index.js's header note):
//      'today-refresh' and the two Explore descend-drills
//      ('today-open-mover'/'today-open-pin'), carried over near-verbatim.
//   6. XSS: every user/external string (workspace name, device name) is
//      escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadAdapter() { return import(rendererUrl('adapters/today-adapter.js')); }
async function loadView() { return import(rendererUrl('screens/today/view.js')); }
async function loadHandlers() { return import(rendererUrl('screens/today/handlers.js')); }
async function loadClock() { return import(rendererUrl('adapters/_shared/dataset-clock.js')); }
async function loadScreen() {
  await import(rendererUrl('screens/today/index.js'));
  const { getScreen, getScreenMeta } = await import(rendererUrl('core/screens.js'));
  return { screen: getScreen('today'), meta: getScreenMeta('today') };
}

function stubApi(over = {}) {
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: over.workspace || (async () => ({ artists: [], activeArtistId: null })) },
        // U7 — the findings channel. DELIBERATELY ABSENT unless a test supplies
        // it: a bridge without `v2.findings` is exactly the state that must fall
        // back to UNGRADED_FINDINGS, and it is the state every pre-U7 test in
        // this file was written against.
        ...(over.findings ? { findings: { load: over.findings } } : {}),
      },
      team: over.team,
      activity: over.activity,
    },
  };
}

/** A minimal read-model payload in the shape `v2:findings:load` returns. */
function findingsPayload(rows, { generation = 4, root = 'deadbeefcafe', passRan } = {}) {
  return {
    accountId: 'a1',
    read: true,
    reason: null,
    generation,
    findingsRoot: root,
    // 053 — the DURABLE "a pass ran" fact. Defaults to "a publication is on
    // record", which is what any real read model emits once a pass has
    // published. Pass `passRan: undefined` explicitly to model a PRE-053
    // producer that does not send the field at all.
    passRan: passRan === undefined ? true : passRan,
    findings: rows,
    counts: {
      notify: rows.filter((r) => r.presentedTier === 'notify').length,
      badge: rows.filter((r) => r.presentedTier === 'badge').length,
      log: 0,
      undecided: 0,
    },
  };
}

/** One relative-staleness finding — the family that produces an ERROR severity. */
const STALE_FINDING = Object.freeze({
  identityFp: 'fp-stale',
  tier: 'notify',
  status: 'active',
  presentedTier: 'notify',
  demotionReason: null,
  detectorId: 'relative-staleness',
  entity: 'account:spotify',
  platform: 'spotify',
  metric: 'monthly_listeners',
  direction: 'n/a',
  qualifier: '',
  window: { start: '2026-07-20', end: '2026-08-10' },
  // 2026-09-25 optimize-16 w0: day COUNTS are whole units in the engine's
  // evidence (`microsString()` only stringifies; the store holds
  // observedGapDays "97" for a 97-day gap). This fixture had them as micros.
  evidence: [
    { k: 'observedGapDays', vMicros: '21' },
    { k: 'medianCadenceDays', vMicros: '1' },
  ],
  rankScoreMicros: '3000000',
  orderKey: '00000000000000000001:fp-stale',
  findingsRoot: 'deadbeefcafe',
  firstSeenGeneration: 4,
});

// ===========================================================================
// 1. loadTodayBoardVM — the page chrome VM
// ===========================================================================

test('loadTodayBoardVM: no artists → empty roster, null activeArtistId, null workspaceName', async () => {
  stubApi({ workspace: async () => ({ artists: [], activeArtistId: null }) });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.artists, []);
  assert.strictEqual(vm.activeArtistId, null);
  assert.strictEqual(vm.workspaceName, null);
});

test('loadTodayBoardVM: resolves workspaceName from the active artist, not the first in the list', async () => {
  stubApi({
    workspace: async () => ({
      artists: [{ id: 'a1', name: 'Elias Thorne III' }, { id: 'a2', name: 'Mr. Synth Man' }],
      activeArtistId: 'a2',
    }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.activeArtistId, 'a2');
  assert.strictEqual(vm.workspaceName, 'Mr. Synth Man', 'the ACTIVE artist names the workspace, not artists[0]');
});

// U7 (2026-08-27) — D-01 CLOSED. `findings` is now GRADED whenever the roster
// reads, and UNGRADED_FINDINGS is what an UNREAD roster still publishes. The
// original pin below is kept verbatim in substance because it is still the
// correct behaviour for a bridge with no findings channel — which is what a
// pre-U7 build, a failed handler and a stubbed test bridge all look like.

test('loadTodayBoardVM: NO findings channel on the bridge → the frozen UNGRADED_FINDINGS shape', async () => {
  stubApi(); // window.api.v2.findings is undefined
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.findings.tierGraded, false);
  assert.strictEqual(vm.findings.passRan, null);
  assert.deepEqual(vm.findings.error, [], 'an empty array, never treated as an all-clear by callers');
  assert.strictEqual(vm.findings.connections, null);
  assert.match(vm.findings.missingModel, /finding-tier/);
});

test('loadTodayBoardVM: a READ roster grades the tier and publishes its error-severity findings', async () => {
  stubApi({
    workspace: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }),
    findings: async () => findingsPayload([STALE_FINDING]),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();

  assert.strictEqual(vm.findings.tierGraded, true, 'a read roster CAN be graded');
  assert.strictEqual(vm.findings.passRan, true, 'a live generation means the pass ran');
  assert.strictEqual(vm.findings.missingModel, null, 'nothing is missing any more');
  assert.strictEqual(vm.findings.error.length, 1);
  // B3 — the rail prints `label`, and the raw engine entity is a store key.
  assert.strictEqual(vm.findings.error[0].label, 'Spotify account');
  assert.strictEqual(vm.findings.error[0].gapDays, 21, 'read from the detector\'s own evidence term');
});

// ── 053 · "RAN AND FOUND NOTHING" IS NOT "NEVER RAN" ────────────────────────
//
// `passRan` used to be derived here from `generation !== null`, and this test
// used to read "a roster READ with nothing live is graded with passRan FALSE"
// — which PINNED the ambiguity: an empty publication inserts no finding row, so
// an account whose pass ran and published nothing produced generation:null and
// was reported, in this very assertion, as a pass that had not run. The Today
// grading pill printed exactly that sentence while the Digest widget, reading
// the same payload's empty family list, printed "the pass ran and published no
// finding". Migration 053 stores the publication, and both surfaces now read
// that one fact. The three states are pinned separately below.

test('loadTodayBoardVM: a pass that RAN and published nothing is passRan TRUE with passFoundNothing TRUE', async () => {
  stubApi({
    workspace: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }),
    // The durable 053 shape: a publication is on record at generation 7, and it
    // carried no finding. `findings: []` and a REAL root, exactly as the engine's
    // refused-but-published path produces.
    findings: async () => findingsPayload([], { generation: 7, root: 'deadbeefcafe', passRan: true }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();

  assert.strictEqual(vm.findings.tierGraded, true, 'the roster answered, so the tier IS graded');
  assert.strictEqual(vm.findings.passRan, true,
    'a pass IS on record — this is the state the pill used to call "no findings pass"');
  assert.strictEqual(vm.findings.passFoundNothing, true,
    'and it is named, so neither the pill nor the digest has to infer it');
  assert.deepEqual(vm.findings.error, [],
    'a GRADED empty error list is a real all-clear — which is exactly what tierGraded:true licenses');
});

test('loadTodayBoardVM: an account with NO publication on record is passRan FALSE', async () => {
  stubApi({
    workspace: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }),
    findings: async () => findingsPayload([], { generation: null, root: null, passRan: false }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();

  assert.strictEqual(vm.findings.tierGraded, true);
  assert.strictEqual(vm.findings.passRan, false, 'false is "nothing is on record", and only that');
  assert.strictEqual(vm.findings.passFoundNothing, null,
    'a pass that did not run found nothing in no meaningful sense — the field refuses to say');
});

test('loadTodayBoardVM: a PRE-053 producer that sends no passRan falls back to the generation, and says so', async () => {
  stubApi({
    workspace: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }),
    // `passRan: null` models a main process older than 053: the field is absent
    // from the payload, the adapter normalizes it to null, and the generation is
    // the only thing left to go on.
    findings: async () => findingsPayload([], { generation: null, root: null, passRan: null }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.findings.tierGraded, true);
  assert.strictEqual(vm.findings.passRan, false, 'the old inference, and ONLY for the old producer');
});

test('loadTodayBoardVM: a REJECTING findings channel falls back to ungraded — never a graded all-clear', async () => {
  stubApi({
    workspace: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }),
    findings: async () => { throw new Error('the store did not answer'); },
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();

  assert.strictEqual(vm.findings.tierGraded, false,
    'a failed read must never grade — an empty error list under tierGraded:true would read as health');
  assert.deepEqual(vm.findings.error, []);
  assert.match(vm.findings.missingModel, /finding-tier/);
});

test('loadTodayBoardVM: a read model reporting read:false is ungraded, not empty', async () => {
  stubApi({
    workspace: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }),
    findings: async () => ({ accountId: 'a1', read: false, reason: 'no-database', findings: [] }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.findings.tierGraded, false);
});

test('loadTodayBoardVM: with NO artist there is no roster to grade — ungraded, and no read is attempted', async () => {
  let called = 0;
  stubApi({
    workspace: async () => ({ artists: [], activeArtistId: null }),
    findings: async () => { called += 1; return findingsPayload([STALE_FINDING]); },
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.findings.tierGraded, false);
  assert.strictEqual(called, 0, 'a findings roster is account-scoped; there is nobody to read for');
});

test('loadTodayBoardVM: integrity — no team API at all → gate "team-coordination"', async () => {
  stubApi(); // window.api.team is undefined
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.integrity.gate, 'team-coordination');
  assert.strictEqual(vm.integrity.devices, null);
});

test('loadTodayBoardVM: integrity — team API present but this device has never paired → gate "not-paired"', async () => {
  stubApi({ team: { status: async () => ({ status: { paired: false } }) } });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.integrity.gate, 'not-paired', 'never paired is a DIFFERENT claim than "devices disagree"');
});

test('loadTodayBoardVM: integrity — paired but the fleet roster does not resolve → gate "fleet-unreadable"', async () => {
  stubApi({ team: { status: async () => ({ status: { paired: true, engineVersion: 'e1' } }) } });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.integrity.gate, 'fleet-unreadable');
});

test('loadTodayBoardVM: integrity — a resolved fleet maps device rows honestly (online → up, offline → waiting, never "disagree")', async () => {
  stubApi({
    team: {
      status: async () => ({ status: { paired: true, engineVersion: 'e7' } }),
      adminFleet: async () => ({ devices: [
        { deviceLabel: 'Studio Mac', online: true, findingsHash: 'h1' },
        { deviceId: 'd2', online: false },
      ] }),
    },
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.integrity.gate, null);
  assert.strictEqual(vm.integrity.engine, 'e7');
  assert.deepEqual(vm.integrity.devices, [
    { name: 'Studio Mac', state: 'up', chip: 'h1' },
    { name: 'd2', state: 'waiting', chip: null },
  ]);
});

// ── D-02 (Wave 2) — the mapper must read the shape the PRODUCER sends ───────
// loadIntegrity's field names (deviceLabel/deviceName/online/findingsChip/
// findingsHash) matched no producer. api.team.adminFleet() resolves
// loadFleetHealth(), whose rows are { peerId, label, status, lastSeen,
// schemaVersion, … } (electron/v2/read-models/fleet-health-read-model.js:
// 116-126). Every live row therefore mapped to name 'device' / state
// 'waiting': a real fleet rendered as an anonymous roster of never-reported
// devices. This row pins the LIVE shape; the row above pins the legacy one.
test('loadTodayBoardVM: integrity — D-02: a PRODUCER-SHAPED fleet row maps to its real label and liveness', async () => {
  stubApi({
    team: {
      status: async () => ({ status: { paired: true, engineVersion: 'e7' } }),
      // Verbatim field set from loadFleetHealth()'s devices[] rows.
      adminFleet: async () => ({ devices: [
        { peerId: 'p1', label: 'Studio Mac', isSelf: true, lastSeen: '2026-08-20T10:00:00Z', schemaVersion: 4, status: 'ok', revoked: false, platformCoverage: {} },
        { peerId: 'p2', label: 'Tour Laptop', isSelf: false, lastSeen: '2026-08-11T10:00:00Z', schemaVersion: 4, status: 'silent', revoked: false, platformCoverage: {} },
        { peerId: 'p3', label: null, isSelf: false, lastSeen: null, schemaVersion: null, status: 'revoked', revoked: true, platformCoverage: {} },
      ] }),
    },
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.integrity.devices, [
    // 'ok' IS the producer's online state — 'online' is never emitted.
    { name: 'Studio Mac', state: 'up', chip: null },
    // Silent is not online, and this screen has one word for that: waiting.
    { name: 'Tour Laptop', state: 'waiting', chip: null },
    // A label-less row falls back to the peerId, never to the anonymous 'device'.
    { name: 'p3', state: 'waiting', chip: null },
  ]);
});

test('loadTodayBoardVM: integrity — D-02: chip stays null because NO producer computes a findings hash', async () => {
  const { integrityState } = await import(rendererUrl('screens/today/alarm-rail.js'));
  stubApi({
    team: {
      status: async () => ({ status: { paired: true, engineVersion: 'e7' } }),
      adminFleet: async () => ({ devices: [
        { peerId: 'p1', label: 'A', status: 'ok' },
        { peerId: 'p2', label: 'B', status: 'ok' },
      ] }),
    },
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.integrity.devices.map((d) => d.chip), [null, null],
    'an absent producer must never be papered over with a fabricated hash');
  const S = integrityState(vm);
  assert.strictEqual(S.awaiting, true, 'two online devices with no hash is AWAITING, not agreement');
  assert.deepEqual(S.agreed, []);
});

test('loadTodayBoardVM: advisory — no activity API or no runs → days: null (never a fabricated 0d)', async () => {
  stubApi();
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.advisory.days, null);
});

test('loadTodayBoardVM: advisory — a dataset date and a newest run compute a real day gap', async () => {
  const { setDatasetDate, resetDatasetClock } = await loadClock();
  setDatasetDate('2026-07-10');
  try {
    stubApi({
      activity: { load: async () => ({ runs: [{ startedAt: '2026-07-04T00:00:00.000Z' }, { finishedAt: '2026-07-06T00:00:00.000Z' }] }) },
    });
    const { loadTodayBoardVM } = await loadAdapter();
    const vm = await loadTodayBoardVM();
    assert.strictEqual(vm.advisory.days, 4, 'gap from the NEWEST run (Jul 6) to the dataset date (Jul 10)');
    assert.strictEqual(vm.datasetDate, '2026-07-10');
  } finally {
    resetDatasetClock();
  }
});

// ===========================================================================
// 2. view.js — boardKickerText() / gradingPillHTML() / advisoryPillHTML()
// ===========================================================================
//
// Owner design review (2026-08-26): the ungraded-tier clause that used to
// close `boardKickerText`'s joined sentence is DEMOTED to its own status
// pill, `gradingPillHTML` — the kicker now states only the workspace/date it
// is actually about, and the grading fact rides in `#statuspills` beside
// `integrityPillHTML`/`advisoryPillHTML`.

test('boardKickerText: dataset date + workspace name, and nothing else', async () => {
  const { boardKickerText } = await loadView();
  const text = boardKickerText({
    datasetDate: '2026-07-06', workspaceName: 'Elias Thorne III', findings: { tierGraded: false },
  });
  // Cold-usability send-back item 2 (2026-08-27): the date clause states it is
  // dataset provenance, not a wall-clock claim — see boardKickerText's own note.
  // 2026-09-24 optimize-16: the abbreviation is written "UTC".
  assert.strictEqual(text, 'today · data through 2026-07-06 UTC · Elias Thorne III');
});

test('boardKickerText: no dataset date in this build states so instead of substituting a wall clock', async () => {
  const { boardKickerText } = await loadView();
  const text = boardKickerText({ datasetDate: null, workspaceName: 'Elias Thorne III', findings: { tierGraded: false } });
  assert.strictEqual(text, 'today · no dataset date in this build · Elias Thorne III');
});

test('boardKickerText: no workspace resolved → the name segment is omitted, not a placeholder', async () => {
  const { boardKickerText } = await loadView();
  const text = boardKickerText({ datasetDate: '2026-07-06', workspaceName: null, findings: { tierGraded: false } });
  assert.strictEqual(text, 'today · data through 2026-07-06 UTC'); // 2026-09-24 optimize-16: "UTC"
});

test('gradingPillHTML: an ungraded build states so, never implying a pass ran', async () => {
  const { gradingPillHTML } = await loadView();
  const html = gradingPillHTML({ findings: { tierGraded: false } });
  assert.match(html, /finding tiers not graded/);
  assert.doesNotMatch(html, /findings pass/);
});

test('gradingPillHTML: a pass that RAN and FOUND NOTHING says both — it is not "no findings pass"', async () => {
  const { gradingPillHTML } = await loadView();
  // 053. This is the exact state the pill and the Digest widget contradicted
  // each other over: the digest said "the pass ran and published no finding"
  // while the pill said "No findings pass has run over this dataset yet."
  const html = gradingPillHTML({
    findings: { tierGraded: true, passRan: true, passFoundNothing: true },
  });
  assert.match(html, />findings pass · none found</);
  assert.match(html, /A findings pass has run over this dataset and published no finding\./);
  assert.doesNotMatch(html, /No findings pass has run/,
    'the one sentence this state may never print');
});

test('gradingPillHTML: passRan null (an unread roster) never claims a pass ran OR did not', async () => {
  const { gradingPillHTML } = await loadView();
  const html = gradingPillHTML({ findings: { tierGraded: true, passRan: null } });
  assert.match(html, /finding tiers not graded/);
  assert.doesNotMatch(html, /findings pass/);
});

test('gradingPillHTML: a graded tier states whether a pass actually ran for THIS workspace', async () => {
  const { gradingPillHTML } = await loadView();
  const ran = gradingPillHTML({ findings: { tierGraded: true, passRan: true } });
  assert.match(ran, />findings pass</);
  const notRan = gradingPillHTML({ findings: { tierGraded: true, passRan: false } });
  assert.match(notRan, />no findings pass</);
});

test('advisoryPillHTML: an unknown gap states the unknown, never a fabricated "0d"', async () => {
  const { advisoryPillHTML } = await loadView();
  const html = advisoryPillHTML({ advisory: { days: null } });
  assert.match(html, /capture history on this Mac unknown/);
  assert.ok(!html.includes('0d'), 'never a fabricated 0d');
});

test('advisoryPillHTML: a known gap states the exact day count', async () => {
  const { advisoryPillHTML } = await loadView();
  const html = advisoryPillHTML({ advisory: { days: 4 } });
  assert.match(html, /no capture on this Mac · 4d/);
});

// ===========================================================================
// 3. renderTodayBoardPage() — the two page branches
// ===========================================================================

test('renderTodayBoardPage: board.ready false → the honest no-artist-workspace empty, never an empty grid', async () => {
  const { renderTodayBoardPage } = await loadView();
  const html = renderTodayBoardPage({ datasetDate: null, workspaceName: null, findings: { tierGraded: false } }, {}, { ready: false, items: [] });
  assert.ok(html.includes('There is no artist workspace to draw a board for.'));
  assert.ok(!html.includes('data-island="today-board"'), 'no board island when there is no board to draw');
});

test('renderTodayBoardPage: XSS — a malicious artist name is escaped in the brief masthead', async () => {
  // 2026-09-27 optimize-16 today: the kicker (which used to carry
  // `workspaceName`) is cut; the brief's masthead (`vm.brief`) is now the
  // page's one place a workspace-scoped name is interpolated.
  const { renderTodayBoardPage } = await loadView();
  const vm = {
    datasetDate: '2026-07-06', workspaceName: 'Elias Thorne III', findings: { tierGraded: false },
    advisory: { days: null }, integrity: { gate: 'not-paired' },
    brief: {
      mastheadArtist: '<script>alert(1)</script>',
      masthead: { line: 'Week ending Sun, Jul 6', leadText: 'No unusual moves', sinceLastSeen: null },
      coverage: { summary: { text: 'Coverage unknown.' }, chips: [] },
      missing: [],
      whatChanged: { top: null, more: [], also: [], moreCount: 0 },
      needsYou: {},
      roster: { state: 'empty' },
    },
  };
  const html = renderTodayBoardPage(vm, {}, { ready: false, items: [] });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'artist name escaped');
  // design-17: the masthead no longer prints the artist name (the sidebar names it),
  // so the name is simply absent; it is never emitted raw.
  assert.ok(!/<script/i.test(html), 'no script element from the name');
});

// ===========================================================================
// 4. Route-scoped board verbs — real BOARD-state mutation, not just DOM
// ===========================================================================

// ── W4-CLOSE2 · THE EMPTY-BOARD REGRESSION PIN ─────────────────────────────
//
// The night's headline live finding: on a SEEDED real-store profile, route
// 'today' drew chrome, masthead and the alarm rail correctly and the WIDGET
// BOARD AREA WAS EMPTY — no cards, no typed-absent cards, not even the honest
// "this board has no widgets on it" state.
//
// Root cause (fixed at screens/today/handlers.js's invalidatePack(), called
// from initBoard()): `boardSnapshot()` memoizes `pack()` under a cache key of
// COLUMN COUNT ALONE. Nothing in that key mentions the items, so a path that
// REPLACES `BOARD.items` at an unchanged column count kept the previous set's
// geometry — and `renderBoardHTML` walks `packed.placed`, not `items`. The
// live sequence is exactly the one this test reproduces: the roster arrives
// EMPTY on the first pass (no artist resolved ⇒ items `[]`, pack cached at
// zero), then POPULATED on a later one ⇒ `placed` stays empty ⇒ the board
// area renders the empty string, while the "no widgets" branch never fires
// because it tests `items.length`, which is 14.
//
// THE PIN IS THE ABSENCE OF A WORKAROUND AS MUCH AS THE ASSERTION. Three
// tests below (and one in tests/screen-ctx-contract.test.js) used to null
// `_BOARD.packed`/`_BOARD.lastCols` BY HAND before reading a snapshot,
// because the bug made a fresh `initBoard()` insufficient. Those lines are
// gone: every test in this section now takes the same path the app takes, so
// a regression in `invalidatePack()` reds this file rather than being papered
// over by the tests that were supposed to catch it.
test('initBoard(): a populated roster arriving AFTER an empty one packs every item — the empty-board regression', async () => {
  const { initBoard, boardSnapshot } = await loadHandlers();

  // Pass 1 — the live first pass: no artist resolves, so the board is empty
  // and `boardSnapshot()` caches a pack of ZERO items at the current column
  // count. This read is the whole point: it is what poisons the cache.
  initBoard({ artists: [] });
  const empty = boardSnapshot();
  assert.strictEqual(empty.items.length, 0, 'no workspace ⇒ no items');
  assert.strictEqual(empty.packed.placed.length, 0, 'and a pack of zero — the cache is now primed at 0');

  // Pass 2 — the roster arrives. NOTHING touches _BOARD; initBoard() alone
  // must invalidate the pack.
  initBoard({ artists: [{ id: 'artist-1', name: 'Elias Thorne III' }] });
  const snap = boardSnapshot();

  assert.ok(snap.items.length > 0, 'a resolved workspace boots its stock default board');
  assert.strictEqual(
    snap.packed.placed.length,
    snap.items.length,
    'every item on the board has packed geometry — a `placed` shorter than `items` is the live '
    + 'empty-board finding (renderBoardHTML walks `placed`, so the board area draws nothing)',
  );
  // Geometry, not just a count: a stale pack could coincidentally match in
  // length while describing a different item set.
  assert.deepEqual(
    snap.packed.placed.map((p) => p.iid),
    snap.items.map((i) => i.iid),
    'the packed geometry describes THESE items, in order — not a previous set that happened to be the same size',
  );
});

test("boardActions.add / boardActions.remove: place and drop a widget by template id, reflected in boardSnapshot()", async () => {
  const { initBoard, boardSnapshot, boardActions } = await loadHandlers();
  initBoard({ artists: [{ id: 'artist-1', name: 'Elias Thorne III' }] });
  const before = boardSnapshot().items.length;

  boardActions.add({ dataset: { wid: 'tasks' } }, {}, 'click');
  const afterAdd = boardSnapshot();
  assert.strictEqual(afterAdd.items.length, before + 1, "'add' places exactly one new card");
  const placed = afterAdd.items.find((i) => i.tpl === 'tasks');
  assert.ok(placed, 'the tasks widget is now on the board');

  boardActions.remove({ dataset: { wid: placed.iid } }, {}, 'click');
  const afterRemove = boardSnapshot();
  assert.strictEqual(afterRemove.items.length, before, "'remove' drops exactly the card it named");
  assert.ok(!afterRemove.items.some((i) => i.iid === placed.iid), 'the removed instance id is gone');
});

test("boardActions.add: a template already on the board and not multi-instance is refused (canAdd guard)", async () => {
  const { initBoard, boardSnapshot, boardActions } = await loadHandlers();
  initBoard({ artists: [{ id: 'artist-1', name: 'Elias Thorne III' }] });
  const before = boardSnapshot().items.length;
  // 2026-09-27 optimize-16 widgets: DEFAULT_LAYOUT is now the three designed
  // kinds (release, streams, posts) at M. 'streams' is one of them and is
  // still non-multi/already-placed by default ('posts' is multi — not a fit
  // for this guard).
  // 1.9 Plan D, Today Task 12: the default board is now the desk; 'desk-streams'
  // is single-instance and already placed.
  boardActions.add({ dataset: { wid: 'desk-streams' } }, {}, 'click'); // already in the default board
  assert.strictEqual(boardSnapshot().items.length, before, 'a non-multi template already placed is a no-op, not a duplicate card');
});

test("boardActions.chrome: sets the board's chrome knob to one of the three named finishes, and refuses an unknown value", async () => {
  const { initBoard, boardSnapshot, boardActions } = await loadHandlers();
  initBoard({ artists: [{ id: 'artist-1', name: 'Elias Thorne III' }] });
  boardActions.chrome({ dataset: { v: 'tinted' } }, {}, 'click');
  assert.strictEqual(boardSnapshot().chrome, 'tinted');
  boardActions.chrome({ dataset: { v: 'not-a-real-chrome' } }, {}, 'click');
  assert.strictEqual(boardSnapshot().chrome, 'tinted', 'an unrecognised chrome value is refused, not silently accepted');
});

// ===========================================================================
// 5. Global actions that survived the swap (index.js header note)
// ===========================================================================

test("'today-refresh' triggers the shared reload pump, and only on click", async () => {
  const { actions } = await loadHandlers();
  let loads = 0;
  const ctx = { _rerenderWithLoad: () => { loads += 1; } };
  actions['today-refresh']({}, ctx, 'change');
  assert.strictEqual(loads, 0, 'non-click event types are ignored');
  actions['today-refresh']({}, ctx, 'click');
  assert.strictEqual(loads, 1);
});

// S9 · U1 (excision): 'today-open-pin' is DELETED and this case narrows to the
// one drill that survives. The pin drill read the legacy `sa_explore_views`
// localStorage store and seeded `exploreConfig`/`exploreMode` to reopen a saved
// series-builder view — a store whose writer and a builder whose renderer are
// both deleted (docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 rules saved views
// superseded by SQLite investigations, migration 047). It was already orphaned
// besides: no Today widget emits `data-pin-id`. Its ABSENCE is asserted below
// rather than merely dropped from the list, so a future re-registration
// without an emitter fails here.
test('the restored Explore descend-drill is registered and no-ops safely on a bad target', async () => {
  const { actions } = await loadHandlers();
  assert.strictEqual(typeof actions['today-open-mover'], 'function');
  assert.strictEqual(actions['today-open-pin'], undefined,
    "'today-open-pin' is deleted (S9 · U1) — its store, its builder and its emitter are all gone");
  const ctx = {};
  await actions['today-open-mover']({ dataset: {} }, ctx, 'click');
  assert.deepEqual(ctx, {}, 'an unknown metric changes nothing');
});

// ===========================================================================
// 6. Registry — the board declares its own narrow contract
// ===========================================================================

test('registry: the board route declares no ctx keys and exactly its own state field (the swap\'s own claim, pinned here too)', async () => {
  const { meta } = await loadScreen();
  // 2026-09-24 optimize-16: the new-goal sheet reads the goal write-flow's five
  // ctx fields (already threaded by build-ctx.js); nothing else is read.
  assert.deepEqual(meta.ctxKeys, ['goalFormOpen', 'goalFormType', 'goalFormDraft', 'goalFormBusy', 'goalFormError']);
  assert.deepEqual(Object.keys(meta.stateInit), ['todayBoard']);
});

test("'today' route actions resolve the board's 18-verb vocabulary, route-scoped", async () => {
  await loadScreen();
  const { getRegisteredAction } = await import(rendererUrl('core/events.js'));
  assert.strictEqual(typeof getRegisteredAction('edit', 'today'), 'function');
  assert.strictEqual(typeof getRegisteredAction('add', 'today'), 'function');
  assert.strictEqual(typeof getRegisteredAction('reset', 'today'), 'function');
  assert.strictEqual(getRegisteredAction('subbar-select', 'today'), undefined, 'the retired sub-tab switch is gone with the briefing Today');
});
