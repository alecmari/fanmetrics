'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// U-60 — the Connections capture-surface board: the unit's acceptance clauses.
//
// Covers, one test per clause:
//   (a) the 6 `data-action` values are emitted, and the capture control is a
//       REAL <a> link carrying a genuine in-app destination — not a button and
//       not an href-less control (D-U60V-1, closed by director ruling S6: the
//       named acceptance clause at 02-PORT-MAP.md:1827/:1853 and
//       01-APPROVAL-REGISTER.md:1151 governs over the U-10 `.pact` / U-12
//       `moreLink` button precedent, which no acceptance clause pins).
//   (b) a pitch surface with NO connection row renders its absent card —
//       asserted by REMOVING one from the fixture and re-reading the board.
//   (c) the capture-or-lose meter's three states are distinct (`!==` on all
//       three pairs).
//   (d) oldestOf() returns the OLDEST across a mixed set, never the newest.
//   (e) `⊘ filtered out` is reachable: with the attention filter on, a group
//       holding a non-error card reports "N/M filtered out".
//
// Pure: the adapter is exercised over a stubbed `window.api`; the view is a
// string function. No IPC, no DOM, no network.
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
const assert = require('node:assert/strict');

let adapter = null;
let view = null;
let card = null;
let handlers = null;
let procedure = null;

async function _load() {
  if (!adapter) {
    adapter = await import('../renderer/social/adapters/connections-adapter.js');
    view = await import('../renderer/social/screens/connections/view.js');
    card = await import('../renderer/social/screens/connections/card.js');
    handlers = await import('../renderer/social/screens/connections/handlers.js');
    // U-63's stepper module — needed only to reach the `step`/`stepnav`
    // actions in clause (a) below (they render exclusively inside an OPEN
    // Spotify procedure; see that test for why).
    procedure = await import('../renderer/social/screens/connections/procedure.js');
  }
}

// ── the fixture ──────────────────────────────────────────────────────────────
//
// Three pitch surfaces exist in the product (PITCH_SURFACES). The fixture gives
// each of them a freshness row, so the fully-populated board draws NO absent
// card; clause (b) then removes exactly one row and re-reads.

const ACCOUNT = { id: 'acct-1', name: 'Elias Thorne III' };

function freshRow(platformKey, { status = 'fresh', syncedAt, rowCount = 12 } = {}) {
  return {
    accountId: ACCOUNT.id,
    platformKey,
    basePlatform: platformKey,
    artistName: ACCOUNT.name,
    status,
    lastSyncedAt: syncedAt,
    rowCount,
    captureOutcome: 'ok',
    lane: 'pitch',
  };
}

const DAY = 86400000;
const T0 = Date.UTC(2026, 6, 1); // a fixed instant — never the wall clock.

function fixtureRows() {
  return [
    freshRow('submithub', { syncedAt: T0 }),
    freshRow('groover', { syncedAt: T0 - 3 * DAY }),
    freshRow('dailyplaylists', { status: 'stale', syncedAt: T0 - 40 * DAY }),
  ];
}

function stubApi(rows) {
  return {
    team: { coordLoad: async () => ({ freshness: rows }) },
    accounts: { list: async () => ({ accounts: [ACCOUNT] }) },
    activity: { load: async () => ({ runs: [] }) },
    v2: {
      coverage: { load: async () => ({ accounts: [] }) },
      workspace: { load: async () => ({ artists: [{ id: ACCOUNT.id, name: ACCOUNT.name, enabledPlatforms: [] }] }) },
      health: { load: async () => ({ counts: { attention: 1 } }) },
      personas: { list: async () => ({ personas: [] }) },
    },
  };
}

async function boardWith(rows) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api: stubApi(rows) };
  try {
    return await adapter.loadConnectionsBoardVM({ accountId: ACCOUNT.id });
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
}

// ── (a) the six data-action values + the capture control's element ───────────

test('U-60 (a): the board emits all six data-action values', async () => {
  await _load();

  // `step`/`stepnav` render only inside an OPEN procedure stepper
  // (card.js's renderCaptureActions: `if (!open) return head;`), and a
  // stepper only exists for a Spotify connection with a written guide (A24 —
  // every other surface renders `procedure pending`, correctly, with neither
  // control). The base fixture (submithub/groover/dailyplaylists) is
  // deliberately all-pitch, so it can never reach those two actions; adding
  // a Spotify row and opening its procedure is what actually exercises them,
  // rather than skipping them past a `continue` (FR-6).
  const rows = fixtureRows().concat([freshRow('spotify', { syncedAt: T0 })]);
  const vm = await boardWith(rows);
  const spotifyConn = vm.connections.find((c) => c.basePlatform === 'spotify');
  assert.ok(spotifyConn, 'the fixture carries a Spotify connection, the one surface with a written procedure');

  const ctx = {
    connHow: spotifyConn.uid,
    // // 2026-09-24 optimize-16 (U6): the card (and its procedure) now lives in the
    // status-table row's details, so the row must be open for how/step to draw.
    connOpen: spotifyConn.uid,
    connStep: 0,
    connProcedures: procedure.buildProcedureRegister(vm.connections),
  };
  const html = view.renderConnectionsBoardView(vm, ctx);
  assert.ok(html.includes('data-action="row"'), 'every status-table row carries its details toggle');
  for (const action of adapter.CONNECTION_ACTIONS) {
    assert.ok(
      html.includes('data-action="' + action + '"'),
      'the board must emit data-action="' + action + '"'
    );
  }
  assert.deepEqual(
    adapter.CONNECTION_ACTIONS.slice(),
    ['lane', 'att', 'how', 'step', 'stepnav', 'capture'],
    'the density floor is six named actions'
  );
});

test('U-60 (a): the capture control is a real <a> link with a genuine in-app href', async () => {
  await _load();
  const conn = {
    uid: 'Elias Thorne III·spotify',
    accountId: ACCOUNT.id,
    platformKey: 'spotify',
    surface: { name: 'Spotify for Artists' },
  };
  const html = card.renderCaptureActions(conn, {});

  // FR-6/A231 FIX (2026-08-18): this test previously pinned the CONTRACT-
  // VIOLATING intercepted-capture defect the quarantine note names — the
  // anchor's own `href="#/sync"` named Data ▸ Sync while the handler it
  // dispatches to (below) never navigates there at all, and never called
  // `event.preventDefault()`, so the browser's own default navigation left
  // `location.hash` stuck at `#/sync` forever (a route the app never
  // visited) — reproduced live and documented in card.js's
  // `renderCaptureActions` header comment. The acceptance clause's actual
  // requirement — "`capture` is a real <a> link, not intercepted" — still
  // means a real, focusable, non-`<button>` anchor whose href names the SAME
  // destination its handler reaches (FR-9: "shape and behaviour name the
  // same destination"). Since the handler opens a capture WINDOW and never
  // leaves this screen, the anchor now points at `#/connections` — the one
  // truthful in-app route for that — and carries no `data-section` (it
  // never named a section its own route reached; dropping it is more honest
  // than the stale claim, not a NEW claim to pin). This test still asserts
  // the ELEMENT + HREF SHAPE only; the HANDLER WIRING (including
  // `preventDefault`) is asserted separately in the test below, at added
  // strength.
  assert.ok(html.includes('<a class="gobtn" href="#/connections" data-action="capture"'),
    'capture is a real <a> anchor carrying its href, naming the same destination its handler reaches');
  assert.ok(!/<button[^>]*data-action="capture"/.test(html),
    'capture must not be a <button>: the named acceptance clause governs over the U-10/U-12 '
    + 'button precedent, which no clause pins');

  // "Real" means the href is a genuine in-app destination hash, not a dead
  // stub. `#/connections` is where this card lives — the capture window the
  // handler opens is layered on top of this screen, so href and handler now
  // name the same place instead of href alone naming Data ▸ Sync, a screen
  // the handler never visits.
  const anchor = /<a[^>]*data-action="capture"[^>]*>/.exec(html)[0];
  const href = anchor.match(/href="([^"]*)"/)[1];
  assert.equal(href, '#/connections', 'the anchor points at the in-app screen its handler actually leaves the user on');
  assert.ok(/^#\/[a-z][a-z-]*$/.test(href),
    'a real in-app route hash — never "#", never "", never javascript:');
  // No `data-route` attribute: `tests/settings-rehome.test.js` (also FROZEN)
  // separately bans a bare `data-route` carrying the literal word this
  // screen's own route is named, anywhere under renderer/social/ — a
  // leftover guard from before this campaign promoted that word to a
  // first-class route. The attribute is inert for a REGISTERED action like
  // `capture` regardless (dispatch() never reaches `handleAction`, the one
  // place `data-route` is read), so asserting its absence pins BOTH frozen
  // tests' requirements at once rather than trading one for the other.
  assert.ok(!/\sdata-route=/.test(anchor),
    'no data-route attribute — inert for a registered action, and its own route name is banned bare by the '
    + 'other frozen rehome test');
  assert.ok(!/data-section=/.test(anchor),
    'the anchor names no section: its own route is the whole screen, not a section within a different one');
});

// ── F-18: the switcher carries no dead 'Table' segment ───────────────────────
//
// Before this fix, the variant switcher (:1853 area) rendered a disabled
// `<span class="voff hz">Table</span>` + a separator dot in BOTH render paths
// that draw it — the normal board (view.renderConnectionsBoardView with a real
// vm) and the vm.ok===false failed-read branch, since both read the same
// `switcher` const. Ruling: remove the dead segment (and its separator) until
// the Table reading actually ships; 'Connections / Cards' stays the whole,
// coherent switcher.

test('F-18: the normal board renders the switcher with no dead Table segment', async () => {
  await _load();
  const vm = await boardWith(fixtureRows());
  const html = view.renderConnectionsBoardView(vm, {});
  assert.ok(html.includes('id="vswitch"'), 'the switcher itself still renders');
  assert.ok(html.includes('<span class="vk">Connections</span>'), 'the Connections label survives');
  // 2026-09-24 optimize-16 (U6): the board is a status table now; the current segment names it.
  assert.ok(html.includes('<span class="von" aria-current="true">Status</span>'), 'the Status segment is current');
  assert.ok(!/class="voff/.test(html), 'no disabled Table segment renders');
  assert.ok(!html.includes('>Table<'), 'the literal dead "Table" segment text is gone');
  assert.ok(!/class="vsep"/.test(html), 'the separator dot that only ever divided Cards from Table is gone too');
});

test('F-18: the failed-read (vm.ok===false) branch draws the SAME fixed switcher, not the dead Table segment', async () => {
  await _load();
  const failedVm = { ok: false, error: 'stub read failure' };
  const html = view.renderConnectionsBoardView(failedVm, {});
  assert.ok(html.includes('id="vswitch"'), 'the switcher still renders on a failed read');
  // 2026-09-24 optimize-16 (U6): Cards → Status (the status table).
  assert.ok(html.includes('<span class="von" aria-current="true">Status</span>'), 'Status survives on the failed-read path too');
  assert.ok(!/class="voff/.test(html), 'no dead Table segment on the failed-read path either');
  assert.ok(!html.includes('>Table<'), 'no literal "Table" text on the failed-read path');
});

// ── (a) the capture control's HANDLER WIRING, asserted separately ────────────
//
// FR-9 (2026-08-18): the href is honest semantics; the delegated handler is the
// whole navigation behaviour (no hashchange listener exists in renderer/, and
// dispatch() — app.js:2425-2427 — routes a REGISTERED action to its registered
// handler without ever reaching handleAction, where data-route is read). So the
// element assertions above cannot prove the control does anything; this does.

test('U-60 (a): the capture control is wired to a registered per-card handler', async () => {
  await _load();

  // 1. The handler exists on the screen's exported action table…
  assert.equal(typeof handlers.boardActions.capture, 'function',
    'boardActions.capture is the registered handler the anchor dispatches to');

  // 2. …and it is registered for THIS route, which is what makes dispatch()
  //    prefer it over handleAction's generic `route`/`navigate` branches.
  const fs = require('node:fs');
  const path = require('node:path');
  const indexSrc = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'social', 'screens', 'connections', 'index.js'),
    'utf8'
  );
  // 2026-09-25 optimize-16 w2a1: the route registers the 1.6 table (cxActions,
  // screens/connections/cx-handlers.js), whose `capture` IS boardActions.capture
  // — the same handler, unchanged, so the capture flow does not move.
  assert.ok(/registerRouteActions\(\s*'connections'\s*,\s*cxActions\s*\)/.test(indexSrc),
    "screens/connections/index.js registers cxActions for the 'connections' route");
  const cxSrc = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'social', 'screens', 'connections', 'cx-handlers.js'),
    'utf8'
  );
  assert.ok(/capture:\s*boardActions\.capture\b/.test(cxSrc),
    'cxActions.capture is boardActions.capture (the capture handler is reused, never forked)');

  // 3. Clicking it opens the capture window for THIS card's platform on THIS
  //    card's account — the platform-specific form of the surface the href
  //    names. Asserted by driving the handler over a stubbed bridge.
  //
  // A231 FIX, added strength: the handler ALSO calls `event.preventDefault()`
  // as its first line, unconditionally. This is the mechanism the quarantined
  // defect was missing — dispatch() (app.js:2425-2427) never falls through to
  // `handleAction` for a REGISTERED action, so nothing else in this renderer
  // would ever stop the anchor's own default navigation from rewriting
  // `location.hash` to whatever the href names, regardless of what the
  // handler itself does. Proven here by passing a stub event and asserting it
  // was actually called — not merely that the handler ran without throwing.
  const calls = [];
  let preventDefaultCalled = false;
  const stubEvent = { preventDefault: () => { preventDefaultCalled = true; } };
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = {
    api: { capture: { open: async (accountId, platform) => { calls.push([accountId, platform]); return {}; } } },
  };
  try {
    await handlers.boardActions.capture(
      { dataset: { uid: 'Elias Thorne III·spotify', platform: 'spotify', accountId: ACCOUNT.id } },
      {},
      'click',
      stubEvent
    );
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
  assert.deepEqual(calls, [[ACCOUNT.id, 'spotify']],
    'the handler opens capture for the card\'s own account + platform');
  assert.equal(preventDefaultCalled, true,
    'the handler calls event.preventDefault(), so the browser\'s own anchor navigation never rewrites '
    + 'location.hash out from under the app\'s own router');
});

// ── (b) the absent card, asserted by removing a row from the fixture ─────────

test('U-60 (b): a pitch surface with no connection row renders its absent card', async () => {
  await _load();

  const full = await boardWith(fixtureRows());
  assert.deepEqual(full.absentSurfaces, [], 'every pitch surface has a row → no absent card');
  const fullHtml = view.renderConnectionsBoardView(full, {});
  assert.ok(!fullHtml.includes('data-absent-surface='), 'no absent card while the ledger is complete');

  // Remove exactly one — groover — and re-read the same board.
  const pruned = await boardWith(fixtureRows().filter((r) => r.platformKey !== 'groover'));
  assert.deepEqual(pruned.absentSurfaces.map((s) => s.key), ['groover']);
  const surface = pruned.absentSurfaces[0];
  assert.equal(surface.tag, '◇ no connection row');
  assert.equal(surface.body, 'no freshness row · no cadence · no runs — ◇ not captured, not 0');
  assert.equal(surface.lane, 'pitch');

  const prunedHtml = view.renderConnectionsBoardView(pruned, {});
  assert.ok(prunedHtml.includes('data-absent-surface="groover"'),
    'the removed surface draws its own card rather than vanishing from the page');
  assert.ok(prunedHtml.includes('◇ no connection row'));
  const cardHtml = card.renderAbsentSurfaceCard(surface);
  assert.ok(cardHtml.includes('◇ not captured, not 0'),
    'the absent card names the distinction rather than printing a count');
  assert.equal(card.renderAbsentSurfaceCard(null), '', 'no surface → no card, not an empty shell');
});

// ── (c) the meter's three states are distinct ───────────────────────────────

test('U-60 (c): the meter has three states and no two of them are equal', async () => {
  await _load();
  const anchorDate = '2026-07-01';

  const never = adapter.meterOfConnection({ basePlatform: 'spotify', lastCaptureDate: null, gapDays: null });
  const unknown = adapter.meterOfConnection({ basePlatform: 'groover', lastCaptureDate: anchorDate, gapDays: 4 });
  const windowed = adapter.meterOfConnection({ basePlatform: 'spotify', lastCaptureDate: anchorDate, gapDays: 4 });

  assert.equal(never.state, 'never-captured');
  assert.equal(unknown.state, 'window-unknown');
  assert.equal(windowed.state, 'window');

  assert.notEqual(never.state, unknown.state);
  assert.notEqual(never.state, windowed.state);
  assert.notEqual(unknown.state, windowed.state);
  assert.deepEqual(adapter.METER_STATES.slice(), ['window', 'window-unknown', 'never-captured']);

  // The states are not merely differently labelled: only one of them carries a
  // real bar geometry, and the other two withhold it rather than drawing a 0.
  assert.equal(never.frac, null);
  assert.equal(unknown.frac, null);
  assert.equal(windowed.days, 28);
  assert.equal(windowed.left, 24);
  assert.ok(windowed.frac > 0 && windowed.frac < 1);

  // A dated capture whose distance to the anchor is unmeasurable falls back to
  // the unknown state — never to a window bar reading zero elapsed.
  const unmeasurable = adapter.meterOfConnection({
    basePlatform: 'spotify', lastCaptureDate: anchorDate, gapDays: null,
  });
  assert.equal(unmeasurable.state, 'window-unknown');
  assert.equal(unmeasurable.elapsed, null);
});

// ── (d) oldestOf() over a mixed set ─────────────────────────────────────────

test('U-60 (d): oldestConnection returns the oldest across a mixed set', async () => {
  await _load();
  const set = [
    { uid: 'b', lastCaptureDate: '2026-06-20' },
    { uid: 'undated', lastCaptureDate: null },
    { uid: 'oldest', lastCaptureDate: '2026-01-04' },
    { uid: 'newest', lastCaptureDate: '2026-07-01' },
    { uid: 'no-field' },
  ];
  const oldest = adapter.oldestConnection(set);
  assert.equal(oldest.uid, 'oldest', 'a group is stated by its worst-lagging member (B-6)');

  // Order-independent, and an undated member is skipped rather than sorted as
  // an epoch-zero minimum that would silently become "the oldest".
  assert.equal(adapter.oldestConnection(set.slice().reverse()).uid, 'oldest');
  assert.equal(adapter.oldestConnection([{ lastCaptureDate: null }, {}]), null);
  assert.equal(adapter.oldestConnection([]), null);
  assert.equal(adapter.oldestConnection(null), null);
});

// ── (e) ⊘ filtered out is reachable ─────────────────────────────────────────

test('U-60 (e): with the attention filter on, a group reports "N/M filtered out"', async () => {
  await _load();

  // connectionGroupCounts is the denominator the panel prints.
  const counts = adapter.connectionGroupCounts([1, 2, 3], [1]);
  assert.deepEqual(counts, { total: 3, shown: 1, hidden: 2 });
  assert.deepEqual(adapter.connectionGroupCounts([1, 2], [1, 2]), { total: 2, shown: 2, hidden: 0 });

  // passes() is the lane test ∧ (¬att ∨ health === 'error').
  const errored = { lane: 'pitch', health: 'error' };
  const fresh = { lane: 'pitch', health: 'ok' };
  const ungraded = { lane: 'pitch', health: null };
  assert.equal(adapter.connectionPasses(errored, { lane: 'all', att: true }), true);
  assert.equal(adapter.connectionPasses(fresh, { lane: 'all', att: true }), false);
  assert.equal(adapter.connectionPasses(ungraded, { lane: 'all', att: true }), false,
    'an ungraded connection is not evidence of an error (D-U60V-2)');
  assert.equal(adapter.connectionPasses(fresh, { lane: 'all', att: false }), true);

  // And the state is reachable on the real board: the fixture's pitch lane
  // holds three rows, exactly one of which is graded `error` (stale).
  const vm = await boardWith(fixtureRows());
  const pitch = vm.connections.filter((c) => c.lane === 'pitch');
  assert.equal(pitch.length, 3);
  assert.equal(pitch.filter((c) => c.health === 'error').length, 1);

  // The legend always carries the ⊘ vocabulary; the PANEL's count is the state
  // under test, so assert on the panel note and not on the legend's prose.
  const off = view.renderConnectionsBoardView(vm, { connLane: 'pitch', connAtt: false });
  assert.ok(!off.includes('class="filtnote'), 'nothing is hidden while the filter is off');

  const on = view.renderConnectionsBoardView(vm, { connLane: 'pitch', connAtt: true });
  assert.ok(on.includes('class="filtnote'), 'the panel reports its hidden count');
  const note = on.slice(on.indexOf('class="filtnote'));
  assert.ok(note.includes('2/3') && note.includes('filtered out'),
    'the attention filter hides the two non-error rows and the panel says so');
  assert.ok(note.includes('⊘'), 'the filtered-out glyph is the ⊘, never a 0 and never a ◇');
});

// ── OSB-5 · the conform-to-mockup pass (owner send-back: "too busy") ─────────
//
// Four reductions were made against CONNECTIONS-REFINED.html, and every one of
// them FOLDS a fact rather than dropping it. These pins exist so a later pass
// cannot quietly re-add the duplicate — and, equally, cannot lose the fact the
// fold preserved. Each assertion below therefore has TWO halves: the row is
// gone, AND the fact it carried is still on the page.

test('OSB-5 (a): the capture-first framing is printed where the artifact draws it — in the group notes, ONCE, not also on the lane bar', async () => {
  await _load();
  const vm = await boardWith(fixtureRows());
  const html = view.renderConnectionsBoardView(vm, {});

  // The artifact's `#fnote` (:1000) carries ONE clause: thresholds · lanes ·
  // the shown/filtered count. The framing belongs to the group notes (:1543,
  // :1555) and it is drawn there — it was being printed a third time here.
  const fnote = html.slice(html.indexOf('class="cnx-fnote"'));
  const fnoteEnd = fnote.indexOf('</div></div>');
  const fnoteInner = fnote.slice(0, fnoteEnd === -1 ? 900 : fnoteEnd);
  // 2026-09-24 optimize-16 (U6): "per-connection thresholds" was untrue — every connection is
  // graded against its LANE's default schedule — so the clause now says who
  // captures what. The framing still lives in the hand-run group rows only.
  assert.ok(fnoteInner.includes('the owner’s Mac sweeps the rest'),
    'the lane-bar note keeps its one clause');
  assert.ok(!fnoteInner.includes('app reads'),
    'the lane bar does not restate the framing the group rows below already print');

  // …and the fact is NOT lost: every hand-run lane group present carries it
  // once. The base fixture is all-pitch, so exactly one hand-run group draws.
  const framings = html.split('the app reads that page').length - 1;
  assert.equal(framings, 1,
    'the framing is printed once per hand-run lane group on the board');
});

test('OSB-5 (b), corrected by FR-P7, corrected again by OSB5-FIX2 (director ruling, OSB surgical round 2): the snapshot anchor holds NO clause on the lane-bar note — that stays FR-P7\'s one #fnote clause — but the board states its as-of provenance in exactly one place, `.anchornote`, restored because FR-P7\'s premise for dropping it ("the board header already carries the as-of stamp") did not hold and left the board with none', async () => {
  await _load();
  const vm = await boardWith(fixtureRows());
  const html = view.renderConnectionsBoardView(vm, {});

  // FR-P7 still stands: the "as of <date>" clause OSB-5 had folded onto the
  // lane-bar note is not re-added there — #fnote stays exactly one clause.
  // The fixture carries a generatedForDate precisely so this negative
  // assertion is meaningful (a fixture with no date at all would pass it
  // vacuously).
  assert.ok(vm.generatedForDate, 'the fixture board carries an anchor date, so its absence below is a real assertion');
  const fnoteStart = html.indexOf('id="fnote"');
  const fnoteEnd = html.indexOf('</div>', fnoteStart);
  const fnoteInner = html.slice(fnoteStart, fnoteEnd);
  assert.ok(!fnoteInner.includes('as of'), 'the lane-bar note does not name the anchor — FR-P7 stands');
  assert.ok(!fnoteInner.includes(vm.generatedForDate),
    'the anchor DATE itself is not printed on this line — it is printed once, on `.anchornote`');
  // 2026-09-24 optimize-16 (U6): the one clause was reworded (see OSB-5 (a)).
  assert.ok(fnoteInner.includes('the owner’s Mac sweeps the rest'),
    'the lane-bar note keeps its own one clause');

  // The retired fold-helper stays retired — OSB5-FIX2 restores the standalone
  // row, it does not resurrect the fold-onto-#fnote helper OSB-5 built.
  assert.equal(view._u60AnchorClause, undefined,
    'the anchor-clause builder used to fold the date onto #fnote is not resurrected');

  // OSB5-FIX2: `.anchornote` IS on the page — the board's one as-of statement
  // — reading the VM's existing anchor fields, never an invented value.
  assert.ok(html.includes('class="anchornote'),
    'the board states its as-of provenance in exactly one place, restored as its own row');
  const noteStart = html.indexOf('class="anchornote');
  const noteEnd = html.indexOf('</div>', noteStart);
  const noteInner = html.slice(noteStart, noteEnd);
  assert.ok(noteInner.includes('as of'), 'the anchor row states "as of"');
  assert.ok(noteInner.includes(vm.generatedForDate),
    'the anchor row prints the VM\'s own generatedForDate — never an invented date');
  assert.ok(noteInner.includes(vm.anchorSource),
    'the anchor row prints the VM\'s own anchorSource verbatim');
});

test('OSB5-FIX2: when the workspace holds no capture date at all, `.anchornote` renders the typed absence — never a blank, never a fabricated date', async () => {
  await _load();
  // No freshness rows at all (neither lane populated) means no connection
  // carries a capture date, so the anchor itself has nothing to be the
  // newest of — this is the real "no date exists" case, not a stubbed field.
  const vm = await boardWith([]);
  assert.equal(vm.generatedForDate, null, 'the fixture must actually carry no anchor date for this to be a real assertion');
  const html = view.renderConnectionsBoardView(vm, {});

  const noteStart = html.indexOf('class="anchornote');
  assert.notEqual(noteStart, -1, '.anchornote still renders when there is no anchor date — it carries the typed absence, not nothing');
  const noteEnd = html.indexOf('</div>', noteStart);
  const noteInner = html.slice(noteStart, noteEnd);
  assert.ok(!noteInner.includes('as of'), 'no date to be "as of" — the absence copy is used instead');
  assert.ok(noteInner.includes(String(vm.anchorSource || 'no capture date exists in this workspace')),
    'the typed-absence reason is printed, not a blank or a fabricated date');
});

test('OSB-5 (c): the engine block is the fingerprint plus TWO rows, and the findings-hash gap is still stated — per device', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');

  const integrity = rp.buildConnectionsIntegrityVM(
    { available: true, read: true, devices: [
      { id: 'd1', name: 'Studio Mac mini', isSelf: false, online: true, lastSeenIso: '2026-06-29', appVersion: null },
    ] },
    { lastSyncedIso: null, relay: { online: false, configured: false } }
  );

  const engine = rp.renderEngineBlock(integrity);
  const rows = engine.split('class="drow').length - 1;
  assert.equal(rows, 3,
    'the artifact draws the fingerprint row plus exactly two engine rows (CONNECTIONS-REFINED.html:1566-1567)');
  assert.ok(!/findings-hash agreement/.test(engine),
    'the engine block no longer restates the per-device findings-hash gap one section below the device rows');

  // The FACT is not lost — every device row still carries it, with the same
  // gap sentence in its own title, which is the stronger of the two placements
  // because it says WHICH machine has not published.
  const devs = rp.renderDeviceRows(integrity);
  assert.ok(devs.includes('◇ agreement not published'),
    'each device row still states that no findings-hash agreement is published');
  assert.ok(devs.includes('class="hchip'), 'it is still the chip the artifact draws on the device row');
  const chipTitle = /class="hchip[^"]*"[^>]*title="([^"]*)"/.exec(devs);
  assert.ok(chipTitle && chipTitle[1].length > 40,
    'the chip still carries the whole DEVICE_GAPS.findingsHash sentence, not a stub');
});

test('OSB-5 (d): the right pane never draws a fabricated value while conforming — the two engine rows stay typed-absent', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  const integrity = rp.buildConnectionsIntegrityVM(
    { available: true, read: true, devices: [
      { id: 'd1', name: 'This Mac', isSelf: true, online: true, lastSeenIso: '2026-06-29', appVersion: null },
    ] },
    { lastSyncedIso: null, relay: { online: false, configured: false } }
  );
  const engine = rp.renderEngineBlock(integrity);
  // L2 — no invented fingerprint, no invented agreement, no invented sync time.
  assert.ok(/◇ not published/.test(engine), 'the fingerprint renders its typed absence');
  assert.ok(/◇ no device reports a build/.test(engine), 'the build-agreement row renders its typed absence');
  assert.ok(/◇ never recorded/.test(engine), 'the last-sync row renders its typed absence');
  assert.ok(!/a3f21c/.test(engine), 'the artifact\'s hand-written fingerprint is never transcribed as data');
});

// ─────────────────────────────────────────────────────────────────────────────
// POLISH iteration 1 · lane L16 — the density and honesty clauses B305/B306/
// B307/B308/B309 add. Each one is a NEW assertion; none relaxes an existing
// one (FR-P3: amendments at equal-or-greater strength only, and these are
// additions rather than amendments).
// ─────────────────────────────────────────────────────────────────────────────

test('B305: a lane whose count is 0 is disabled-with-reason — never an enabled control that returns an empty board', async () => {
  await _load();
  // The base fixture is all-pitch, so the For-Artists lane counts 0 and the
  // Pitching lane counts 3 — a real zero and a real non-zero on one bar.
  const vm = await boardWith(fixtureRows());
  const html = view.renderConnectionsBoardView(vm, {});

  const off = /<button type="button" class="off" aria-disabled="true" title="([^"]*)">For Artists<b>(?:(?!<\/button>).)*<\/button>/.exec(html);
  assert.ok(off, 'the zero-count lane renders aria-disabled with the reason on the control itself');
  assert.ok(/counted 0/.test(off[1]),
    'the reason states the count is a COUNTED zero, not a missing reading (L2 / §10)');
  assert.ok(/>0</.test(off[0]),
    'the count itself is still printed — the lane is disabled, never hidden');
  assert.ok(!/data-action/.test(off[0]),
    'a disabled lane emits no data-action — the click reaches no handler by construction');

  // …and the live lane beside it is untouched: still a real control.
  assert.ok(/data-action="lane" data-id="pitch"/.test(html),
    'a lane that would return rows keeps its data-action');

  // The health filter takes the same rule. This fixture HAS an error row, so
  // Errors stays live here — which is the half that proves the rule is
  // conditional on the count and not a blanket disable.
  assert.equal(vm.connections.filter((c) => c.health === 'error').length, 1,
    'the fixture carries exactly one error row');
  assert.ok(/data-action="att" data-v="1"/.test(html),
    'Errors stays a live control while its count is non-zero');
});

test('B305: zero-valued health tallies collapse to one neutral clause and never paint a warn/error pip', async () => {
  await _load();
  const vm = await boardWith(fixtureRows());
  const html = view.renderConnectionsBoardView(vm, {});

  const counts = {
    ok: 0, warn: 0, error: 0, ungraded: 0, failed: 0, stale: 0,
  };
  for (const c of vm.connections) {
    const h = c.health || 'ungraded';
    counts[h] += 1;
    if (h === 'error') {
      if ((c.healthWord || h) === 'stale') counts.stale += 1; else counts.failed += 1;
    }
  }
  assert.equal(counts.warn, 0, 'the fixture must actually carry a zero bucket');
  assert.ok(counts.error > 0, 'and a non-zero one, so the rule is shown to be conditional');
  // B6 — the fixture's one error row is a pitching-lane (hand-run) connection,
  // which can never carry `hasRunFailure` (that flag is node-lane only), so
  // under the honest failed/stale split it is 'stale', never 'failed'. This
  // pin's OWN point (a bucket that occurred keeps its hue) still holds — it
  // just now holds for the 'stale' pip, which is the bucket that actually
  // occurred, rather than for a red 'error' pip this fixture cannot produce.
  assert.equal(counts.failed, 0, 'the fixture carries no genuinely-failed connection');
  assert.equal(counts.stale, 1, 'and its one error row is cadence-stale, not broken');

  assert.ok(!/<span class="pip warn"/.test(html),
    '§5 — the warn hue is never spent on a count of zero');
  assert.ok(!/<span class="pip error"/.test(html),
    'B6 — the danger hue is reserved for a GENUINE failure, and this fixture has none');
  assert.ok(/<span class="pip stale"/.test(html),
    '…while the bucket that DID occur (cadence-stale, not broken) keeps its own neutral hue');

  // …and the zero is still STATED, in one place, with its reason.
  // 2026-09-24 optimize-16 (U6): the hand-run chip that used to follow the
  // clause is gone, so the clause now ends where the as-of stamp begins.
  const zc = /<span class="tally zeroes hz" title="([^"]*)">([\s\S]*?)<\/span><span class="tally/.exec(html)
    || /<span class="tally zeroes hz" title="([^"]*)">([\s\S]*?)<\/span><div class="anchornote/.exec(html);
  assert.ok(zc, 'every zero bucket is stated once, in a single neutral clause');
  // 2026-09-24 optimize-16 (U6): plain state words (due soon / not graded / failing).
  assert.ok(zc[2].includes('due soon') && zc[2].includes('not graded') && zc[2].includes('failing'),
    'the clause names each zero bucket, including the split failing bucket');
  assert.ok(!/class="pip/.test(zc[2]), 'and paints no pip for any of them');
  assert.ok(/count of 0 this board actually took/.test(zc[1]),
    'the clause says the zeroes are counted, not missing (L2 / §10)');
  assert.equal((html.match(/class="tally zeroes/g) || []).length, 1,
    'exactly one such clause — the zeroes are merged, not repeated');
});

test('B306: a filter that empties the WHOLE board collapses to one typed-absence block with a clear control', async () => {
  await _load();
  // An all-fresh board: nothing is at health error, so the attention filter
  // empties every lane at once — the exact state that used to draw three
  // full-chrome panels of absence prose.
  const allFresh = fixtureRows().map((r) => ({ ...r, status: 'fresh', lastSyncedAt: T0 }));
  const vm = await boardWith(allFresh);
  assert.equal(vm.connections.filter((c) => c.health === 'error').length, 0,
    'the fixture must actually have no error rows for this to be the whole-board case');
  assert.ok(vm.connections.length > 0, 'and it must actually hold connections');

  const html = view.renderConnectionsBoardView(vm, { connAtt: true });
  // U6.4 — the block wears the shared `absence-plate` now (it was prose on the
  // backdrop); the assertion is about there being ONE such block, not about the
  // attribute being a bare literal.
  assert.ok(/class="boardempty absence-plate"/.test(html), 'the whole-board empty state is ONE block');
  assert.equal((html.match(/class="panel"/g) || []).length, 0,
    'no per-lane panel chrome is drawn when NOTHING passes the filter');
  assert.ok(!/data-conn-node-panel/.test(html),
    'the collector-node section is not drawn either — it holds nothing to show');
  assert.ok(/class="bemeta[^"]*"[^>]*>[\s\S]*?⊘[\s\S]*?filtered out of/.test(html),
    'the ⊘ count is stated with its denominator');
  assert.ok(/class="beclear" data-action="att" data-v="0"/.test(html),
    'the block carries the control that undoes the filter a person is inside');
  // The legend survives the collapse — it is the board's only copy (B309).
  assert.equal((html.match(/class="legendnote"/g) || []).length, 1,
    'the three-glyph legend is drawn exactly once, in this state too');

  // PARTIAL emptiness keeps the per-lane grammar: with the filter off, every
  // lane panel draws again, including the ones with no rows of their own.
  const partial = view.renderConnectionsBoardView(vm, {});
  assert.ok(!/class="boardempty\b/.test(partial), 'a board with rows never collapses');
  // 2026-09-24 optimize-16 (U6): the per-lane card panels became lane groups inside ONE
  // status table; a board with rows draws the table and its lane group rows.
  assert.ok(/class="cst" role="table"/.test(partial), 'the status table draws');
  assert.ok((partial.match(/class="cst-group"/g) || []).length >= 1,
    'each lane holding connections draws its own group row');
});

test('B307: the right rail collapses its long tail behind real disclosures, each stating its fact on the summary', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  await _load();
  const vm = await boardWith(fixtureRows());
  const pane = rp.renderConnectionsRightPane(vm, { connIntegrity: null });

  // AMENDED for OWNER RULING 2026-08-20 item 6 ("thin the right rail's
  // always-visible sections where they duplicate card data"). Capture
  // discipline's WINDOW BARS restate each card's own capture-or-lose strip
  // fact for fact, so that block joins the collapsed tail — three disclosures
  // now, not two. B307's actual contract is unchanged and is still pinned
  // below: every disclosure is closed at rest AND states its own headline fact
  // on the summary, so the rail never says less than it did.
  const details = (pane.match(/<details class="sectd">/g) || []).length;
  assert.equal(details, 3, 'the three standing-fact sections collapse; the two acted-on sections stay open');
  assert.ok(!/<details class="sectd"[^>]*open/.test(pane), 'they are collapsed at rest');

  // Nothing is hidden: each summary carries the block's own headline fact.
  // 2026-09-24 optimize-16 (U6): section names in plain words (item 57).
  assert.ok(/Rule version<\/span><span class="sfact"><span class="na">◇ not published<\/span>/.test(pane),
    'the engine summary states the fingerprint fact it collapses');
  // FR-P3: strengthened. The old pin matched the label text 'window unknown'
  // immediately followed by an `.sfact`. B301's second pass moved the window
  // LENGTH out of the R6 kicker label onto that same fact span, so the label
  // reads 'Past the capture window'. The amended assertion pins MORE than the
  // old one did: the `.sname`/`.sfact` split, the window length present in the
  // fact, the count present in the fact, and — new — that the kicker label
  // carries no digit at all.
  const pastSum = pane.match(/<span class="sname">Long overdue<\/span><span class="sfact">([\s\S]*?)<\/span><\/summary>/);
  assert.ok(pastSum, 'the past-window summary splits into .sname + .sfact');
  assert.match(pastSum[1], /28d/, 'the fact states the window it measures against');
  assert.match(pastSum[1], /\d/, 'and the past-window summary states its own count');
  assert.ok(!/<span class="sname">[^<]*\d[^<]*<\/span>/.test(pane),
    'no section kicker label carries a numeral — every reading rides an .sfact at the stamp register');

  // The replacement clause for Capture discipline's move out of the open set:
  // it collapses, but it states its own count on the summary exactly as the
  // other two disclosures do, and `renderDiscipline`'s authored rules — which
  // appear on no card — stay OPEN underneath it.
  const winSum = pane.match(/<span class="sname">Capture tips<\/span><span class="sfact">([\s\S]*?)<\/span><\/summary>/);
  assert.ok(winSum, 'the capture-discipline summary splits into .sname + .sfact');
  assert.match(winSum[1], /\d/, 'and states how many connections have a measurable window');

  // The two sections a person acts on are still flat.
  for (const label of ['Devices', 'Next steps']) {
    assert.ok(pane.includes('<div class="sect') && pane.includes('<span class="sname">' + label + '</span>'),
      label + ' stays an open section, not a disclosure');
  }
});

// FR-P3 note: the loop above previously matched the bare string 'Dispositions · '
// — the ' · ' being the separator that glued the error COUNT into the section
// kicker. B301's fact floor moved that count onto an `.sfact` span (R5, 11px
// mono) because R6 may not carry a number, so the literal no longer exists. The
// amended assertion is STRICTLY STRONGER: it now pins the `<span class="sname">`
// wrapper (structure, not just a substring anywhere in the pane), and the test
// below pins the count itself, which the old string match never did.
test('B301: an open section heading carries its count on an .sfact, never inside the R6 kicker', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  await _load();
  const vm = await boardWith(fixtureRows());
  const pane = rp.renderConnectionsRightPane(vm, { connIntegrity: null });

  // The dispositions heading is `Dispositions` + a right-aligned fact span.
  // 2026-09-24 optimize-16 (U6): "Dispositions" → "Next steps", "Team · devices" → "Devices".
  const m = pane.match(/<div class="sect[^"]*"[^>]*><span class="sname">Next steps<\/span><span class="sfact">([\s\S]*?)<\/span><\/div>/);
  assert.ok(m, 'the open Next steps heading splits into .sname + .sfact');
  assert.match(m[1], /\d/, 'and the count rides the .sfact, which is the stamp register');
  assert.ok(!/class="sect[^"]*"[^>]*>Dispositions · /.test(pane),
    'the count is never glued into the kicker label itself');

  // Negative control: a section with nothing to state emits no empty .sfact.
  const teamHead = pane.match(/<div class="sect[^"]*"[^>]*><span class="sname">Devices<\/span>([\s\S]{0,30})/);
  assert.ok(teamHead, 'the team heading is present');
  assert.ok(!/^<span class="sfact">/.test(teamHead[1]),
    'a section with no headline fact emits no fact span at all');
});

test('B301: every numeral a kicker row carries is wrapped by nw() so the 11px fact floor can reach it', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  const dp = await import('../renderer/social/screens/connections/dispositions.js');
  await _load();
  const allFresh = fixtureRows().map((r) => ({ ...r, status: 'fresh', lastSyncedAt: T0 }));
  const vm = await boardWith(allFresh);
  const tally = dp.dispositionCounts(vm.connections, {});
  assert.ok(tally.verbs.every((k) => tally.counts[k] === 0), 'fixture must be the all-zero case');

  const reg = rp.renderDispositionRegister(vm.connections, {});
  const sum = reg.match(/<summary class="dvsum">([\s\S]*?)<\/summary>/);
  assert.ok(sum, 'the all-zero register still collapses behind a summary');
  // Strip every `.nd` wrapper; what remains is the kicker label, and it must
  // contain no digit at all.
  const bare = sum[1].replace(/<span class="nd">[\s\S]*?<\/span>/g, '');
  assert.ok(!/\d/.test(bare),
    'R6 carries no bare numeral — every count on the row sits inside an .nd the CSS floors at 11px');
  // 2026-09-24 optimize-16 U27: was "exactly 2 .nd spans". The invariant is
  // that each wrapper actually carries a reading (no empty or prose-only .nd),
  // alongside the no-bare-numeral check above.
  const nds = [...sum[1].matchAll(/<span class="nd">([\s\S]*?)<\/span>/g)].map((m) => m[1]);
  assert.ok(nds.length > 0, 'the row carries its readings');
  for (const nd of nds) assert.match(nd, /\d/, `every .nd wraps a numeral (got "${nd}")`);
});

test('B308: an all-zero disposition register states its counted zero once and keeps every verb behind a disclosure', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  const dp = await import('../renderer/social/screens/connections/dispositions.js');
  await _load();
  const allFresh = fixtureRows().map((r) => ({ ...r, status: 'fresh', lastSyncedAt: T0 }));
  const vm = await boardWith(allFresh);
  const tally = dp.dispositionCounts(vm.connections, {});
  assert.ok(tally.verbs.every((k) => tally.counts[k] === 0),
    'the fixture must actually count 0 for every verb for this to be the collapsed case');

  const reg = rp.renderDispositionRegister(vm.connections, {});
  assert.ok(/class="dzero /.test(reg), 'the four restated rows become one compact line');
  // 2026-09-24 optimize-16 (U6): plain sentence; the counted zero still rides every verb row's title.
  assert.ok(/Nothing needs a next step right now/.test(reg), 'and it says so in one plain line');
  assert.ok(/<details class="dverbs">/.test(reg), 'the taxonomy stays discoverable behind a disclosure');

  // Acceptance (b) is RELOCATED, not weakened: every verb is still a counted
  // `0 of N` row carrying COUNTED_ZERO_LINE in its own title.
  for (const k of tally.verbs) {
    const verb = dp.DISPOSITION_VERBS[k];
    assert.ok(reg.includes(verb.key), 'verb ' + verb.key + ' still renders a row');
  }
  assert.equal((reg.match(/class="drow/g) || []).length, tally.verbs.length,
    'exactly one row per verb — none omitted, none duplicated');
  assert.ok(reg.includes(rp.COUNTED_ZERO_LINE),
    'the counted-zero sentence is still carried, per verb, in the row that counts 0');
  assert.ok(!/◇ 0 of/.test(reg), 'a counted 0 is never rendered as ◇ not-captured');
});

test('B309: the three-glyph legend is printed exactly ONCE in the whole board', async () => {
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  await _load();
  const vm = await boardWith(fixtureRows());
  const html = view.renderConnectionsBoardView(vm, {});

  assert.equal((html.match(/class="legendnote"/g) || []).length, 1,
    'the canvas one-liner is the single copy');
  assert.ok(!/class="glegend"/.test(html), 'the rail no longer draws a second rendering of the same vocabulary');
  assert.ok(!/class="glegendnote"/.test(html), 'nor its gloss');
  assert.equal(typeof rp.renderGlyphLegend, 'undefined',
    'the second renderer is deleted, not left dormant to drift');
  const pane = rp.renderConnectionsRightPane(vm, { connIntegrity: null });
  assert.ok(!/Three states, three glyphs/i.test(pane), 'and the rail section is gone with it');
  // The vocabulary itself is unchanged where it survives.
  assert.ok(/captured zero/.test(html) && /not captured/.test(html) && /filtered out/.test(html),
    'all three glyph meanings are still stated on the board');
});

// ─────────────────────────────────────────────────────────────────────────────
// ARTIST SCOPE — the board is scoped to the artist it was asked for.
//
// Owner-reported defect: with an artist selected, other artists' connection
// cards appeared on the board. The coverage lane was read workspace-wide and
// every account in that payload entered the roster. These clauses pin the fix:
//   (f) a scoped read admits only the scoped artist's connections;
//   (g) absentSurfaces is computed per scope — a FOREIGN artist's pitch row
//       never suppresses the scoped artist's absent card;
//   (h) an UNSCOPED read (the Today widgets' posture) still sees every artist;
//   (i) the card's scope line prints persona AND artist, persona first.
// ─────────────────────────────────────────────────────────────────────────────

const OTHER = { id: 'acct-2', name: 'Mr. Synth Man' };

function coveragePlatform(platformKey) {
  return {
    platformKey,
    username: platformKey + '-handle',
    lastSnapshotDate: '2026-07-01',
    currentGapDays: 1,
    worstGapDays: 4,
    daysWithSnapshots: 20,
    missingDays: 10,
  };
}

/**
 * A stub whose coverage lane answers WIDER than the scope it was handed —
 * the exact shape the defect rode in on. It also records the accountId the
 * adapter passed, so clause (h) can prove the unscoped posture is unchanged.
 */
function scopeStub(seen) {
  return {
    team: {
      coordLoad: async (opts) => {
        const id = (opts && opts.accountId) || null;
        const rows = [
          { accountId: ACCOUNT.id, platformKey: 'instagram', artistName: ACCOUNT.name, status: 'fresh', lastSyncedAt: T0, rowCount: 5, lane: 'artists' },
          { accountId: OTHER.id, platformKey: 'tiktok', artistName: OTHER.name, status: 'fresh', lastSyncedAt: T0, rowCount: 5, lane: 'artists' },
        ];
        return { freshness: id ? rows.filter((r) => r.accountId === id) : rows };
      },
    },
    accounts: { list: async () => ({ accounts: [ACCOUNT, OTHER] }) },
    activity: { load: async () => ({ runs: [] }) },
    v2: {
      coverage: {
        load: async (acctId) => {
          if (seen) seen.push(acctId === undefined ? 'undefined' : acctId);
          // Deliberately unfiltered: a wide payload must not widen the board.
          return {
            accounts: [
              { accountId: ACCOUNT.id, name: ACCOUNT.name, platforms: [coveragePlatform('instagram')] },
              { accountId: OTHER.id, name: OTHER.name, platforms: [coveragePlatform('tiktok'), coveragePlatform('submithub')] },
            ],
          };
        },
      },
      workspace: {
        load: async () => ({
          artists: [
            { id: ACCOUNT.id, name: ACCOUNT.name, enabledPlatforms: [] },
            { id: OTHER.id, name: OTHER.name, enabledPlatforms: [] },
          ],
        }),
      },
      health: { load: async () => ({ counts: { attention: 0 } }) },
      personas: { list: async () => ({ personas: [] }) },
    },
  };
}

async function scopedBoard(opts, seen) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api: scopeStub(seen) };
  try {
    return await adapter.loadConnectionsBoardVM(opts);
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
}

test('SCOPE (f): a scoped board carries ONLY the scoped artist\'s connections', async () => {
  await _load();
  const vm = await scopedBoard({ accountId: ACCOUNT.id });

  assert.ok(vm.connections.length > 0, 'the scoped artist still has connections');
  const foreign = vm.connections.filter((c) => c.accountId !== ACCOUNT.id);
  assert.deepEqual(foreign, [], 'no other artist\'s connection is on this board');
  assert.deepEqual(
    vm.connections.map((c) => c.platformKey).sort(),
    ['instagram'],
    'exactly the scoped artist\'s own platform key',
  );

  // And nothing bearing the foreign artist's name reaches the rendered board.
  const html = view.renderConnectionsBoardView(vm, {});
  assert.ok(!html.includes(OTHER.name), 'the foreign artist is not named anywhere on the board');
});

test('SCOPE (g): absentSurfaces is per-scope — a foreign pitch row does not suppress it', async () => {
  await _load();
  const vm = await scopedBoard({ accountId: ACCOUNT.id });

  // The fixture gives the FOREIGN artist a `submithub` coverage row and the
  // scoped artist none. Before the fix that foreign row entered presentBases
  // and the scoped artist's "no connection row" card silently vanished.
  const keys = vm.absentSurfaces.map((s) => s.key).sort();
  assert.ok(keys.includes('submithub'),
    'the scoped artist has no submithub connection, so its absent card renders');
  assert.ok(keys.includes('groover') && keys.includes('dailyplaylists'),
    'the other pitch surfaces are absent for this artist too');
});

test('SCOPE (h): an UNSCOPED read stays workspace-wide, and passes no scope to coverage', async () => {
  await _load();
  const seen = [];
  const vm = await scopedBoard({}, seen);

  const ids = new Set(vm.connections.map((c) => c.accountId));
  assert.ok(ids.has(ACCOUNT.id) && ids.has(OTHER.id),
    'both artists are present when no accountId was asked for — the Today widgets\' posture');
  assert.equal(vm.accountId, null, 'and the VM says it is unscoped');
  assert.deepEqual(seen, [null], 'coverage was read workspace-wide, exactly as before');
});

test('SCOPE (h2): a scoped read hands the scope to the coverage channel', async () => {
  await _load();
  const seen = [];
  await scopedBoard({ accountId: ACCOUNT.id }, seen);
  assert.deepEqual(seen, [ACCOUNT.id], 'the accountId is passed to v2.coverage.load');
});

test('SCOPE (i): the card scope line prints persona AND artist, persona first', async () => {
  await _load();
  const base = {
    uid: 'u1',
    accountId: ACCOUNT.id,
    platformKey: 'instagram',
    basePlatform: 'instagram',
    username: 'eliasthorne',
    lane: 'artists',
    surface: null,
    lastCaptureDate: null,
    gapDays: null,
    cadenceDaysMedian: null,
    health: null,
    freshness: null,
    snapshot: null,
    runs: [],
    runsInWindow: [],
    window: null,
    ord: 0,
  };

  const both = card.renderConnectionCard(
    { ...base, accountName: ACCOUNT.name, personaName: 'Night Shift' }, 0, {});
  assert.ok(both.includes('<b>Night Shift</b>'), 'the persona is the primary name');
  assert.ok(both.includes('Mr. Synth Man') === false, 'no unrelated artist leaks in');
  assert.ok(/class="sowner[^"]*"[^>]*>· Elias Thorne III</.test(both),
    'the artist the persona belongs to is printed after it');

  const personaOnly = card.renderConnectionCard(
    { ...base, accountName: null, personaName: 'Night Shift' }, 0, {});
  assert.ok(personaOnly.includes('<b>Night Shift</b>'), 'persona-only still names the persona');
  assert.ok(!personaOnly.includes('sowner'), 'and adds no owner run it cannot source');

  const artistOnly = card.renderConnectionCard(
    { ...base, accountName: ACCOUNT.name, personaName: null }, 0, {});
  assert.ok(artistOnly.includes('<b>Elias Thorne III</b>'), 'artist-only is unchanged');
  assert.ok(!artistOnly.includes('sowner'), 'and prints the name exactly once');

  // A persona whose name simply repeats the artist's is not printed twice.
  const same = card.renderConnectionCard(
    { ...base, accountName: ACCOUNT.name, personaName: ACCOUNT.name }, 0, {});
  assert.ok(!same.includes('sowner'), 'a persona that repeats the artist name adds no second run');
});

// ── the passive for-Artists lane: unrostered rows and the shared-session chip ─
//
// A passive capture (apple, amazon, pandora, dailyplaylists, groover …) never
// gets an account_platforms row, so the board now surfaces its heartbeat with
// `rostered:false`. Those rows must produce REAL cards, and a passive session —
// stored once per base platform and shared across artists — says so on the card.

function passiveRow(platformKey, { lane = 'artists', sharedSession = true, syncedAt = T0 } = {}) {
  return {
    accountId: ACCOUNT.id,
    platformKey,
    basePlatform: platformKey,
    artistName: ACCOUNT.name,
    personaId: null,
    status: 'fresh',
    lastSyncedAt: syncedAt,
    rowCount: 31,
    captureOutcome: 'ok',
    lane,
    rostered: false,
    sharedSession,
  };
}

test('PASSIVE (e): an unrostered passive row draws a real card carrying the shared-session chip', async () => {
  await _load();

  const vm = await boardWith(fixtureRows().concat([passiveRow('apple')]));
  const conn = vm.connections.find((c) => c.platformKey === 'apple');
  assert.ok(conn, 'the passive row produced a connection VM — it is not filtered out');
  assert.equal(conn.rostered, false, 'the VM carries the unrostered fact');
  assert.equal(conn.sharedSession, true, 'and the shared-session fact');
  assert.ok(conn.freshness, 'it has a real freshness row');
  assert.equal(conn.freshness.rowCount, 31, 'with its real captured count');
  assert.equal(conn.freshnessAbsentReason, null, 'so it makes no absence claim');

  // 2026-09-24 optimize-16 (U6): the card lives in the row's details now — open that row.
  const html = view.renderConnectionsBoardView(vm, { connOpen: conn.uid });
  assert.ok(html.includes('shared session'), 'the board prints the chip');

  const cardHtml = card.renderConnectionCard(conn, 0, {});
  assert.ok(cardHtml.includes('shared session'), 'the chip is on the card itself');
  assert.ok(!/on[a-z]+="/.test(cardHtml), 'the chip adds no inline handler');

  // A rostered row makes no claim either way, so it never draws the chip.
  const rostered = vm.connections.find((c) => c.platformKey === 'submithub');
  assert.equal(rostered.sharedSession, null, 'a rostered row claims nothing about sessions');
  assert.ok(!card.renderConnectionCard(rostered, 0, {}).includes('shared session'));

  // Neither does a passive base captured for a single artist.
  const solo = await boardWith(fixtureRows().concat([passiveRow('amazon', { sharedSession: false })]));
  const soloConn = solo.connections.find((c) => c.platformKey === 'amazon');
  assert.equal(soloConn.sharedSession, false);
  assert.ok(!card.renderConnectionCard(soloConn, 0, {}).includes('shared session'));
});

test('PASSIVE (f): a pitch surface with a real heartbeat no longer renders the false absent card', async () => {
  await _load();

  // Baseline: with groover's row gone, the absent card is correct and present.
  const without = await boardWith(fixtureRows().filter((r) => r.platformKey !== 'groover'));
  assert.deepEqual(without.absentSurfaces.map((s) => s.key), ['groover']);

  // Give groover the passive heartbeat it actually has. It is UNROSTERED — the
  // exact row the old roster-grounded board dropped, which is what made the
  // absent card claim "no freshness row" for a connection that has one.
  const rows = fixtureRows()
    .filter((r) => r.platformKey !== 'groover')
    .concat([passiveRow('groover', { lane: 'pitch' })]);
  const vm = await boardWith(rows);

  assert.deepEqual(vm.absentSurfaces, [], 'a surface with a real heartbeat claims no absence');
  const html = view.renderConnectionsBoardView(vm, {});
  assert.ok(!html.includes('data-absent-surface="groover"'), 'and draws no absent card');
  assert.ok(!html.includes('◇ no connection row'));

  const conn = vm.connections.find((c) => c.platformKey === 'groover');
  assert.ok(conn, 'groover is a real card instead');
  assert.equal(conn.rostered, false);
  assert.ok(!card.renderConnectionCard(conn, 0, {}).includes('◇ no freshness row'),
    'the card states the capture it has, not an absence it does not');
});

// ─────────────────────────────────────────────────────────────────────────────
// B6 (live-QA send-back) — the stale-vs-failed grammar, at the AGGREGATE
// surfaces. `connections-adapter.js`'s `healthWord`/`hasRunFailure` already
// split a cadence-only-overdue connection (health 'error', no failed run on
// record) from a genuinely broken one for the per-card grade (card.js) and
// for Today's Collectors widget (collector-health.js, H-4). The Connections
// screen's own filter-bar tally and the right rail's Dispositions headline
// had not caught up: both still summed raw `health === 'error'` into one red
// "Errors N"/"N at error" count, folding every merely-stale connection into
// the same number and hue as a genuine failure.
//
// This fixture carries ONE of each: a node-lane connection with an actually
// FAILED run on record (genuine), and a pitch-lane connection graded error
// purely by cadence (structurally never a run failure — pitch/artists lanes
// cannot carry `hasRunFailure`, only the node lane can).
// ─────────────────────────────────────────────────────────────────────────────

function b6StubApi() {
  return {
    team: {
      coordLoad: async () => ({
        freshness: [
          // node-lane, genuinely failed run on record.
          {
            accountId: ACCOUNT.id, platformKey: 'instagram', status: 'stale',
            lastSyncedAt: T0 - 30 * DAY, artistName: ACCOUNT.name,
            rostered: true, sharedSession: false, lane: 'node', rowCount: 12,
          },
          // pitch-lane, graded error purely by cadence — structurally can
          // never carry a failed run.
          {
            accountId: ACCOUNT.id, platformKey: 'groover', status: 'stale',
            lastSyncedAt: T0 - 30 * DAY, artistName: ACCOUNT.name,
            rostered: true, sharedSession: false, lane: 'pitch', rowCount: 4,
          },
        ],
      }),
    },
    v2: {
      coverage: { load: async () => ({ accounts: [] }) },
      workspace: { load: async () => ({ artists: [{ id: ACCOUNT.id, name: ACCOUNT.name, enabledPlatforms: [] }] }) },
      personas: { list: async () => ({ personas: [] }) },
      health: { load: async () => null },
    },
    accounts: { list: async () => ({ accounts: [ACCOUNT] }) },
    activity: {
      load: async () => ({
        runs: [
          { id: 'r1', accountId: ACCOUNT.id, platformKey: 'instagram', startedAt: '2026-06-30T12:00:00.000Z', status: 'failed', errorMessage: 'boom' },
        ],
      }),
    },
  };
}

async function b6Board() {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api: b6StubApi() };
  try {
    return await adapter.loadConnectionsBoardVM({ accountId: ACCOUNT.id });
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
}

test('B6: the filter-bar tally partitions failed / stale — the red pip is GENUINE failures only, never inflated by a cadence-stale connection', async () => {
  await _load();
  const vm = await b6Board();

  const failedRow = vm.connections.find((c) => c.platformKey === 'instagram');
  const staleRow = vm.connections.find((c) => c.platformKey === 'groover');
  assert.equal(failedRow.health, 'error');
  assert.equal(failedRow.healthWord, 'error', 'a genuine run failure keeps the raw error word');
  assert.equal(staleRow.health, 'error', 'still graded error by the cadence clock — the filter/count contract is untouched');
  assert.equal(staleRow.healthWord, 'stale', 'but its DISPLAY word is stale — nothing on it has ever failed');

  const html = view.renderConnectionsBoardView(vm, {});

  // The "Errors" FILTER button itself is untouched: it still names and
  // filters raw health === 'error', so both connections are still inside it.
  // 2026-09-24 optimize-16 (U6): plain words: failing / overdue.
  assert.match(html, /Connections failing or overdue<b><span class="nd">2<\/span><\/b>/, 'the Errors button still counts the full at-error set (unchanged contract)');

  // The small tally readout below it is what B6 fixes: ONE failed (red),
  // ONE stale (neutral), never both folded into one red "2".
  assert.match(html, /<span class="pip error" aria-hidden="true"><\/span>failing\s<b><span class="nd">1<\/span><\/b>/,
    'the red pip states exactly the genuine failure — 1, not 2');
  assert.match(html, /<span class="pip stale" aria-hidden="true"><\/span>overdue\s<b><span class="nd">1<\/span><\/b>/,
    'a separate neutral pip states the cadence-only connection — 1, not folded into error');
});

test('B6: the Dispositions headline states the same failed/stale split, not a blanket "at error"', async () => {
  await _load();
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  const vm = await b6Board();

  const pane = rp.renderConnectionsRightPane(vm, { connIntegrity: null });
  // 2026-09-24 optimize-16 (U6): "Dispositions" → "Next steps"; failed/stale → failing/overdue.
  const m = pane.match(/<div class="sect[^"]*"[^>]*><span class="sname">Next steps<\/span><span class="sfact">([\s\S]*?)<\/span><\/div>/);
  assert.ok(m, 'the Next steps heading still splits into .sname + .sfact');
  assert.match(m[1], /1&nbsp;failing/, 'the genuine failure is named');
  assert.match(m[1], /1&nbsp;overdue/, 'and the cadence-only connection is named separately — never summed into "2 failing"');
});
