'use strict';

// tests/today-progressive-settlement.test.js — THE FIRST PAINT NO LONGER WAITS
// FOR THE SLOWEST WIDGET.
//
// THE DEFECT THESE ROWS PIN SHUT. app.js's boot awaits `loadRouteData()` before
// its first `render()`, and Today's route `load()` used to await its ENTIRE
// widget batch (`await loadWidgetData()` → `Promise.allSettled` over the
// fourteen-card default layout). So the app's first paint — chrome included,
// none of which depends on any widget — inherited the latency of the single
// slowest card on the board. One cold discography read held the whole window
// blank.
//
// WHAT REPLACED IT, and what each section below proves:
//
//   A · Today's `load()` returns while the reads are still in flight, with a
//       typed `loading` envelope already open for every placed card, so the
//       render that follows it paints the real board geometry immediately.
//   B · A read that lands late patches ITS OWN CARD and nothing else: no board
//       rebuild, no `requestRender()`, no route-level commit, no full-app
//       render. Same leaf-patch doctrine `cover-slots.js` established for
//       covers, applied at the card boundary.
//   C · `top-movers` reads the catalogue through the same single-flight lane
//       `streaming-snapshot` owns, instead of opening a second full
//       discography load — and the lane is keyed by the QUESTION (account and
//       window), so sharing it can never make a card labelled "90d" print a
//       7-day gain.
//   D · EQUIVALENCE. Once everything has settled, the board is byte-identical
//       to what the old await-everything path produced for the same data.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

const ARTISTS = [{ id: 'a1', name: 'Elias Thorne III' }];

function installWindow(over = {}) {
  // Rows that need a document stand one up themselves; every other row must
  // start without one, exactly as the pure view-model tests in this suite's
  // sibling files do.
  delete globalThis.document;
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: async () => ({ artists: ARTISTS, activeArtistId: 'a1' }) },
        ...over,
      },
    },
  };
  return globalThis.window;
}

async function loadHandlers() { return import(rendererUrl('screens/today/handlers.js')); }
async function loadBoard() { return import(rendererUrl('screens/today/board.js')); }

/** A promise a row resolves by hand, so "still in flight" is a real state. */
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// ===========================================================================
// A · THE FIRST RENDER HAPPENS BEFORE THE WIDGET PROMISES RESOLVE
// ===========================================================================

test('A1: beginWidgetData() returns the envelope map SYNCHRONOUSLY, with every placed read still in flight', async () => {
  installWindow();
  const handlers = await loadHandlers();
  const board = await loadBoard();
  handlers._resetSettlementForTest();

  const slow = deferred();
  let loadCalls = 0;
  if (!board.getWidget('prog-slow')) {
    board.registerWidget('prog-slow', {
      title: 'prog-slow', tray: 'prog-slow', cat: 'Test', sizes: ['2x1'],
      load: () => { loadCalls += 1; return slow.promise; },
      render: (cfg, item, data) => '<div class="slow-body">' + String(data && data.mark) + '</div>',
    });
  }

  handlers.initBoard({ artists: ARTISTS, activeArtistId: 'a1' });
  handlers.boardActions.add({ dataset: { wid: 'prog-slow' } });
  const item = handlers.boardSnapshot().items.find((it) => it.tpl === 'prog-slow');
  assert.ok(item, 'the slow card is placed');

  // Placing a card is itself a board mutation, and that mutation opens the
  // card's envelope through the same lane. Drop it — the real cross-screen
  // verb for "the question this card asked has a different answer now" — so the
  // call under test is measured against a card with no reading in hand, which
  // is the state a route entry actually finds.
  handlers.invalidateWidgetsByTemplate('prog-slow');
  loadCalls = 0;

  // THE CALL UNDER TEST. No `await` — it must hand back the map on the spot.
  const map = handlers.beginWidgetData();

  assert.ok(map, 'the map is returned synchronously, not as a promise');
  assert.strictEqual(typeof map.then, 'undefined', 'it is the map itself, never a thenable');
  assert.strictEqual(map[item.iid].phase, 'loading',
    'the card already carries a typed loading envelope, so the first paint has real geometry to draw');
  assert.strictEqual(map, handlers.widgetDataSnapshot(),
    'and it is the lane BY REFERENCE — the VM cannot drift from the board');

  // `runWidgetLoad` invokes `load()` inside `Promise.resolve().then(...)` — the
  // wrapper that turns a SYNCHRONOUS throw into an ordinary rejection — so the
  // call itself lands one microtask later. The envelope above is what the first
  // paint reads, and it was already open before this tick.
  await null;
  assert.ok(loadCalls >= 1, 'the read was kicked off');
  assert.strictEqual(handlers.widgetDataSnapshot()[item.iid].phase, 'loading',
    'and it is STILL in flight — nothing about this path waits for it');

  slow.resolve({ mark: 'landed' });
  await slow.promise;
});

test('A2: Today\'s route load() RESOLVES while its widgets are still in flight', async () => {
  installWindow();
  const handlers = await loadHandlers();
  const board = await loadBoard();
  handlers._resetSettlementForTest();

  const slow = deferred();
  if (!board.getWidget('prog-route-slow')) {
    board.registerWidget('prog-route-slow', {
      title: 'prog-route-slow', tray: 'prog-route-slow', cat: 'Test', sizes: ['2x1'],
      load: () => slow.promise,
      render: () => '<div>ok</div>',
    });
  }

  await import(rendererUrl('screens/today/index.js'));
  const { getScreen } = await import(rendererUrl('core/screens.js'));
  const screen = getScreen('today');

  const state = { activeArtistId: 'a1', todayBoard: null };
  await screen.load(state);
  handlers.boardActions.add({ dataset: { wid: 'prog-route-slow' } });
  const item = handlers.boardSnapshot().items.find((it) => it.tpl === 'prog-route-slow');
  handlers.beginWidgetData();

  // THE PIN. The route's load has already resolved — the deferred read has
  // NOT. Under the old `await loadWidgetData()` this line was unreachable
  // until `slow.resolve()` ran, which is precisely the defect.
  assert.strictEqual(handlers.widgetDataSnapshot()[item.iid].phase, 'loading',
    'the route load returned with this read still open');

  // And the paint it enables draws the card in its OWN grid slot, wearing the
  // shared typed loading face — not collapsed into the parked strip.
  const snap = handlers.boardSnapshot();
  const html = board.renderBoardHTML(snap.items, snap.packed,
    { editing: false, data: snap.data, cols: 4 });
  assert.match(html, new RegExp('data-wid="' + item.iid + '"[^>]*data-avail="settling"'),
    'the in-flight card holds its own grid slot');
  assert.ok(html.includes('data-absence="loading"'),
    'and draws the house typed loading state (a static skeleton — no animation loop)');

  slow.resolve({ ok: true });
  await slow.promise;
});

// ===========================================================================
// B · A LATE WIDGET PATCHES ONLY ITS OWN CARD
// ===========================================================================

/**
 * The smallest document that can answer the settle path's three questions:
 * "where is the board?", "where is this card?", and "what got written?".
 *
 * Same hand-rolled counting-host idiom `tests/render-regions.test.js` uses for
 * its commit spy — an `innerHTML`/`outerHTML` setter that records instead of a
 * DOM implementation.
 */
function fakeDoc(cardIids) {
  const cards = new Map();
  for (const iid of cardIids) {
    cards.set(iid, { iid, writes: [], set outerHTML(v) { this.writes.push(v); }, get outerHTML() { return ''; } });
  }
  const boardWrites = [];
  const boardEl = {
    writes: boardWrites,
    dataset: {},
    // `currentCols()` measures the viewport and the board; 1440 × 1200 is the
    // four-column case the stock layout is designed around.
    clientWidth: 1200,
    style: { setProperty() {} },
    set innerHTML(v) { boardWrites.push(v); },
    get innerHTML() { return ''; },
    querySelector(sel) {
      const m = /data-wid="([^"]+)"/.exec(sel);
      if (!m) return null;
      return cards.get(m[1].replace(/\\(.)/g, '$1')) || null;
    },
  };
  globalThis.document = {
    documentElement: { clientWidth: 1440 },
    getElementById: (id) => (id === 'sa-board' ? boardEl : null),
    querySelector: () => null,
  };
  return { boardEl, cards };
}

test('B1: a late widget rewrites ITS OWN card node — the board host is never reassigned, and no render region is marked', async () => {
  installWindow();
  const handlers = await loadHandlers();
  const board = await loadBoard();
  const regions = await import(rendererUrl('core/render-regions.js'));
  regions._resetRenderRegionsForTest();
  handlers._resetSettlementForTest();

  // The card's read is swappable: PLACING a card is itself a board mutation and
  // runs its own (non-progressive, repainting) batch, so the row lets that
  // first read land normally and only then arms the deferred one it measures.
  let nextRead = Promise.resolve({ mark: 'placed' });
  const late = deferred();
  if (!board.getWidget('prog-late')) {
    board.registerWidget('prog-late', {
      title: 'prog-late', tray: 'prog-late', cat: 'Test', sizes: ['2x1'],
      load: () => nextRead,
      render: (cfg, item, data) => '<div class="late">' + String(data && data.mark) + '</div>',
    });
  }
  if (!board.getWidget('prog-quiet')) {
    board.registerWidget('prog-quiet', {
      title: 'prog-quiet', tray: 'prog-quiet', cat: 'Test', sizes: ['2x1'],
      render: () => '<div class="quiet">quiet</div>', // no load() at all
    });
  }

  handlers.initBoard({ artists: ARTISTS, activeArtistId: 'a1' });
  // Settle the board the workspace actually carries (the stock layout, whose
  // cards read the stubbed window.api) FIRST, so the only thing still moving
  // in this row is the card under test.
  await handlers.loadWidgetData();
  handlers.boardActions.add({ dataset: { wid: 'prog-late' } });
  handlers.boardActions.add({ dataset: { wid: 'prog-quiet' } });
  const items = handlers.boardSnapshot().items;
  const lateItem = items.find((it) => it.tpl === 'prog-late');
  const quietItem = items.find((it) => it.tpl === 'prog-quiet');
  // Let the placement batch land — its repaint has nowhere to go yet (no
  // document), so the board is quiet by the time the row starts measuring.
  await handlers.loadWidgetData();
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
  nextRead = late.promise;

  // The app paints. Stand up the document the paint would have produced and
  // tell the board that this is the layout now on screen — exactly what
  // `mountBoard()` does after every full-page render.
  const { boardEl, cards } = fakeDoc([lateItem.iid, quietItem.iid]);
  handlers._notePaintedForTest();
  regions._resetRenderRegionsForTest(); // the boot render's own flags are not ours

  // Placing the card opened its envelope through the board-MUTATION path
  // (`syncWidgetData({ repaint: true })`); drop it so this row measures the
  // ROUTE-ENTRY path — the progressive one.
  handlers.invalidateWidgetsByTemplate('prog-late');
  handlers.beginWidgetData();
  assert.strictEqual(boardEl.writes.length, 0,
    'opening the envelope is not itself a paint — the loading face rides the render already scheduled');

  // …and NOW the read lands.
  late.resolve({ mark: 'landed' });
  await late.promise;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(boardEl.writes.length, 0,
    'the board host was never reassigned — no rerenderBoard(), no board-wide rebuild');
  assert.strictEqual(cards.get(lateItem.iid).writes.length, 1,
    'exactly the settling card was rewritten, exactly once');
  assert.strictEqual(cards.get(quietItem.iid).writes.length, 0,
    'the card that did not change was not touched');
  assert.match(cards.get(lateItem.iid).writes[0], /class="late">landed</,
    'and it was rewritten with its own resolved reading');
  assert.match(cards.get(lateItem.iid).writes[0], /data-avail="live"/,
    'the patched card states its settled status');

  // THE ROUTE-LEVEL PIN. Nothing about a widget resolving may reach the
  // three-region commit engine: no region marked, no frame armed.
  assert.strictEqual(regions.hasDirtyRegions(), false,
    'no render region was marked dirty by a widget settling');
  assert.strictEqual(regions.isCommitScheduled(), false,
    'and no route/chrome/overlays commit was armed');

  delete globalThis.document;
});

test('B2: settles that land in one frame COALESCE — and a card that must LEAVE the grid takes the board re-render, once', async () => {
  installWindow();
  const handlers = await loadHandlers();
  const board = await loadBoard();
  handlers._resetSettlementForTest();

  // Swappable reads, for the same reason B1 uses them: placement runs its own
  // repainting batch, and this row measures the ROUTE-ENTRY batch after it.
  let okNext = Promise.resolve({ fine: true });
  let failNext = Promise.resolve({ fine: true });
  const okRead = deferred();
  const failRead = deferred();
  if (!board.getWidget('prog-pair-ok')) {
    board.registerWidget('prog-pair-ok', {
      title: 'prog-pair-ok', tray: 'prog-pair-ok', cat: 'Test', sizes: ['2x1'],
      load: () => okNext, render: () => '<div>ok</div>',
    });
  }
  if (!board.getWidget('prog-pair-fail')) {
    board.registerWidget('prog-pair-fail', {
      title: 'prog-pair-fail', tray: 'prog-pair-fail', cat: 'Test', sizes: ['2x1'],
      load: () => failNext, render: () => '<div>never drawn</div>',
    });
  }

  handlers.initBoard({ artists: ARTISTS, activeArtistId: 'a1' });
  await handlers.loadWidgetData(); // settle the stock board first — see B1
  handlers.boardActions.add({ dataset: { wid: 'prog-pair-ok' } });
  handlers.boardActions.add({ dataset: { wid: 'prog-pair-fail' } });
  const items = handlers.boardSnapshot().items;
  const okItem = items.find((it) => it.tpl === 'prog-pair-ok');
  const failItem = items.find((it) => it.tpl === 'prog-pair-fail');
  await handlers.loadWidgetData();
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
  okNext = okRead.promise;
  failNext = failRead.promise;

  const { boardEl, cards } = fakeDoc([okItem.iid, failItem.iid]);
  handlers._notePaintedForTest();

  // COALESCING NEEDS A FRAME. `scheduleSettleFlush` degrades to a synchronous
  // flush without `requestAnimationFrame` — the same way render-regions.js's
  // `scheduleCommit` does, and for the same reason (the renderer must never
  // silently stop painting). node:test has no rAF, so this row installs the
  // frame queue it is measuring, exactly as tests/render-regions.test.js does.
  const frames = [];
  const realRaf = globalThis.requestAnimationFrame;
  const realCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.cancelAnimationFrame = () => {};

  try {
    handlers.invalidateWidgetsByTemplate(['prog-pair-ok', 'prog-pair-fail']);
    handlers.beginWidgetData();

    // Two settles inside ONE frame — and one of them PARKS, which changes what
    // the packer is given and therefore genuinely requires a repack.
    okRead.resolve({ fine: true });
    failRead.reject(new Error('SQLITE_BUSY'));
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));

    assert.strictEqual(frames.length, 1,
      'both settles folded into ONE armed frame, not one frame each');
    assert.strictEqual(boardEl.writes.length, 0, 'and nothing was written before that frame ran');

    frames[0]();

    assert.strictEqual(boardEl.writes.length, 1,
      'the relayout is ONE in-place board-subtree render for the whole batch, not one per settle');
    assert.strictEqual(cards.get(okItem.iid).writes.length, 0,
      'no per-card patch is also applied — the board render already carries both cards');
    assert.match(boardEl.writes[0], /wparked/, 'the failed card left the grid for the parked strip');
    assert.match(boardEl.writes[0], /SQLITE_BUSY/, 'carrying its own reason');
  } finally {
    globalThis.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCancel;
    handlers._resetSettlementForTest();
    delete globalThis.document;
  }
});

// ===========================================================================
// C · ONE CATALOG READ, SHARED — AND KEYED BY THE QUESTION
// ===========================================================================

function installDiscography() {
  const calls = [];
  installWindow({
    discography: {
      load: async (accountId, opts) => {
        calls.push({ accountId, opts: opts || null });
        return {
          summary: [], sourceMix: [],
          releases: [{ id: 'r1', title: 'Song A', total: 100, weekAbs: 10, weekAnchorDate: '2026-08-01' }],
        };
      },
    },
  });
  return calls;
}

async function loadSnapshotLane() {
  return import(rendererUrl('screens/today/widgets/streaming-snapshot.js'));
}

test('C1: two top-movers cards on the same window pay for ONE discography read', async () => {
  const calls = installDiscography();
  const lane = await loadSnapshotLane();
  lane.resetCatalogLaneForTest();
  const board = await loadBoard();
  await import(rendererUrl('screens/today/widgets/index.js'));

  const movers = board.getWidget('top-movers');
  assert.ok(movers && typeof movers.load === 'function', 'top-movers declares the FR-7 seam');

  const a = movers.load({ scope: 'releases', window: '90' }, { accountId: 'a1' });
  const b = movers.load({ scope: 'releases', window: '90' }, { accountId: 'a1' });
  const [va, vb] = await Promise.all([a, b]);

  assert.strictEqual(calls.length, 1, 'ONE read served both cards — the lane single-flighted them');
  assert.strictEqual(va, vb, 'and both cards hold the very same reading');
  assert.deepStrictEqual(calls[0], { accountId: 'a1', opts: { windowDays: 90 } },
    'the card\'s own window is carried into the read, not dropped at the lane\'s door');
});

test('C2: top-movers shares the lane streaming-snapshot owns — same question, one read', async () => {
  const calls = installDiscography();
  const lane = await loadSnapshotLane();
  lane.resetCatalogLaneForTest();
  await import(rendererUrl('screens/today/widgets/index.js'));

  // Every consumer of the DEFAULT question — the snapshot card, a pinned
  // release, a head-to-head — collapses onto one flight…
  const [x, y, z] = await Promise.all([
    lane.loadCatalog('a1'), lane.loadCatalog('a1'), lane.loadCatalog('a1'),
  ]);
  assert.strictEqual(calls.length, 1, 'three default-question consumers, one read');
  assert.ok(x === y && y === z, 'all three hold the same reading');

  // …and a movers card asking that same default question joins it rather than
  // opening a second full discography load.
  const again = await lane.loadCatalog('a1');
  assert.strictEqual(calls.length, 1, 'still one read — the lane is a memo, not a per-call fetch');
  assert.strictEqual(again, x);
});

test('C3: the lane is keyed by the QUESTION — a 90-day movers card never inherits a 7-day gain', async () => {
  const calls = installDiscography();
  const lane = await loadSnapshotLane();
  lane.resetCatalogLaneForTest();

  // THE EQUIVALENCE GUARD. `weekAbs` — the number top-movers ranks by — is
  // computed FROM `windowDays` in discography-read-model.js. The lane's unkeyed
  // default is the read model's 7-day weekly delta. If sharing collapsed these
  // two onto one read, a card labelled "90 days" would print a seven-day gain.
  await Promise.all([lane.loadCatalog('a1'), lane.loadCatalog('a1', 90)]);
  assert.strictEqual(calls.length, 2, 'two different questions are two honest reads');
  assert.deepStrictEqual(calls[0].opts, null, 'the default lane calls with no opts at all (the pinned call shape)');
  assert.deepStrictEqual(calls[1].opts, { windowDays: 90 });

  await lane.loadCatalog('a1', 30);
  assert.strictEqual(calls.length, 3, 'and a third window is a third read');
});

test('C4: a different artist drops every lane — no window may outlive its workspace', async () => {
  const calls = installDiscography();
  const lane = await loadSnapshotLane();
  lane.resetCatalogLaneForTest();

  await Promise.all([lane.loadCatalog('a1'), lane.loadCatalog('a1', 90)]);
  assert.strictEqual(calls.length, 2);

  await lane.loadCatalog('a2', 90);
  assert.strictEqual(calls.length, 3, 'the second artist re-reads rather than answering from a1\'s memo');
  assert.strictEqual(calls[2].accountId, 'a2');

  // And a1's own lanes are gone, not shadowed — going back re-reads.
  await lane.loadCatalog('a1', 90);
  assert.strictEqual(calls.length, 4, 'a1\'s 90-day lane was dropped when the workspace changed');
});

// ===========================================================================
// D · EQUIVALENCE — THE SETTLED BOARD IS THE OLD BOARD
// ===========================================================================

test('D1: once everything has settled, the board is byte-identical to the old await-everything render', async () => {
  installWindow();
  const handlers = await loadHandlers();
  const board = await loadBoard();
  handlers._resetSettlementForTest();

  // Three cards covering the three settled classes the policy distinguishes:
  // real content, an honest empty, and a failed read that parks.
  const defs = {
    'prog-eq-live': { load: async () => ({ read: true, rows: [{ ttl: 'a finding' }] }) },
    'prog-eq-empty': { load: async () => ({ read: true, rows: [] }) },
    'prog-eq-fail': { load: async () => { throw new Error('nope'); } },
  };
  for (const [tpl, def] of Object.entries(defs)) {
    if (!board.getWidget(tpl)) {
      board.registerWidget(tpl, {
        title: tpl, tray: tpl, cat: 'Test', sizes: ['2x1'],
        render: (cfg, item, data) => '<div>' + tpl + ':' + JSON.stringify(data) + '</div>',
        ...def,
      });
    }
  }

  handlers.initBoard({ artists: ARTISTS, activeArtistId: 'a1' });
  for (const tpl of Object.keys(defs)) handlers.boardActions.add({ dataset: { wid: tpl } });
  const tpls = Object.keys(defs);
  const items = handlers.boardSnapshot().items.filter((it) => tpls.includes(it.tpl));
  assert.strictEqual(items.length, 3, 'all three equivalence cards are placed');

  // The comparison is scoped to THESE THREE CARDS, rendered through the real
  // `renderBoardHTML`. The rest of the workspace's stock board is deliberately
  // excluded: its templates read the app's real adapters, whose answers are not
  // a function of anything this row changes, and including them would compare
  // noise rather than the two settlement paths.
  const renderThree = (data) => board.renderBoardHTML(items, { placed: [], holes: [] },
    { editing: false, data, cols: 4 });

  /** A comparable copy of just these three cards' envelopes. */
  const laneOf = () => {
    const snap = handlers.widgetDataSnapshot();
    const out = {};
    for (const it of items) {
      const e = snap[it.iid];
      out[it.tpl] = e ? { phase: e.phase, value: e.value, error: e.error } : null;
    }
    return out;
  };
  const dataOf = () => {
    const snap = handlers.widgetDataSnapshot();
    const out = {};
    for (const it of items) out[it.iid] = snap[it.iid];
    return out;
  };

  // ── PATH 1 · THE OLD SHAPE: await the whole batch, then paint once.
  handlers.invalidateWidgetsByTemplate(tpls);
  await handlers.loadWidgetData();
  const awaitedLane = laneOf();
  const awaitedHtml = renderThree(dataOf());

  // ── PATH 2 · THE NEW SHAPE: kick off, return, let every card settle on its
  // own. Same board, same items, same stubbed reads.
  handlers.invalidateWidgetsByTemplate(tpls);
  handlers.beginWidgetData();
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
  const settledLane = laneOf();
  const settledHtml = renderThree(dataOf());

  assert.deepStrictEqual(settledLane, awaitedLane,
    'every envelope settles to the same phase, value and reason by either path');
  assert.strictEqual(settledHtml, awaitedHtml,
    'progressive settlement changes WHEN the board paints, never WHAT it paints');

  // …and that shared output really does exercise all three settled classes.
  assert.match(settledHtml, /wparked/, 'the failed card still parks, exactly as before');
  assert.match(settledHtml, /data-avail="empty"/, 'the honest empty still states its own status in place');
  assert.match(settledHtml, /data-avail="live"/, 'the card with content still draws in place');
  assert.ok(!settledHtml.includes('data-avail="settling"'),
    'nothing is left in flight — this really is the settled board');
});

// ===========================================================================
// E · THE COLD-START STRIP JUDGES SETTLED CARDS ONLY
// ===========================================================================
//
// THE DEFECT THESE ROWS PIN SHUT (adversarial finding, 2026-08-31). Today's
// `.start-here` onboarding strip (view.js's `startHereStripHTML`) counted
// `availabilityOf(...) === 'live'` against EVERY placed instance and showed
// itself while fewer than half were live. Section A above is exactly the state
// that breaks: on the new first paint every data-bearing card carries an open
// `loading` envelope, so `live === 0` — a perfect cold-start score — and a
// board the owner has been filling for months flashed the "Start here" strip.
//
// And it could not take itself back down. Section B's whole point is that a
// settle is a LEAF PATCH: no `rerenderBoard()`, no route render. The strip sits
// OUTSIDE `#sa-board`, so neither the card patch nor the board re-render
// reached it, and the false strip survived until some unrelated app render.
//
// The counted population is now the SETTLED cards, and the strip says nothing
// at all while any read is in flight. Because that means its verdict is only
// knowable at final-settle, the settle path repaints the strip's own slot node
// — a bounded, strip-only patch, never a route render (E4).

const THREE_DOORS = /class="start-here"/;

/** A board of N cards, all reading the given envelope shape. */
async function stripBoard(prefix, n) {
  const board = await loadBoard();
  const items = [];
  for (let i = 0; i < n; i += 1) {
    const tpl = prefix + '-' + i;
    if (!board.getWidget(tpl)) {
      board.registerWidget(tpl, {
        title: tpl, tray: tpl, cat: 'Test', sizes: ['2x1'],
        load: async () => ({}), render: () => '<div>' + tpl + '</div>',
      });
    }
    items.push(board.makeItem(tpl, '2x1'));
  }
  return items;
}

const LOADING = { phase: 'loading', value: null, error: null };
const READ_LIVE = { phase: 'ready', value: { read: true, rows: [{ ttl: 'x' }] } };
const READ_EMPTY = { phase: 'ready', value: { read: true, rows: [] } };

function envelopes(items, entry) {
  const data = {};
  for (const it of items) data[it.iid] = (typeof entry === 'function' ? entry(it) : entry);
  return data;
}

test('E1: FIRST PAINT — every card settling paints NO strip, however cold the count looks', async () => {
  installWindow();
  const view = await import(rendererUrl('screens/today/view.js'));
  const board = await loadBoard();
  const items = await stripBoard('strip-fp', 4);

  const html = view.startHereStripHTML(items, { data: envelopes(items, LOADING) }, false);

  assert.strictEqual(html, '',
    'a board whose reads are all still in flight makes NO claim about being cold');

  // THE PIN, STATED AS THE OLD RULE. This really is the state the previous
  // denominator scored as a perfect cold start: zero live out of four placed,
  // with every one of them merely settling rather than answered.
  const data = envelopes(items, LOADING);
  const avails = items.map((it) => board.availabilityOf(it, { data }));
  assert.deepStrictEqual(avails, ['settling', 'settling', 'settling', 'settling'],
    'every card is in flight');
  assert.strictEqual(avails.filter((a) => a === 'live').length, 0,
    'so `live` is 0 of 4 — which under the old whole-board denominator showed the strip');
});

test('E2: SETTLED HEALTHY — the same board, once its reads land, still paints no strip', async () => {
  installWindow();
  const view = await import(rendererUrl('screens/today/view.js'));
  const items = await stripBoard('strip-healthy', 4);

  const html = view.startHereStripHTML(items, { data: envelopes(items, READ_LIVE) }, false);
  assert.strictEqual(html, '', 'a populated board never advertises the cold-start doors');
});

test('E3: SETTLED COLD — a genuinely empty profile DOES get the strip once settlement resolves', async () => {
  installWindow();
  const view = await import(rendererUrl('screens/today/view.js'));
  const items = await stripBoard('strip-cold', 4);

  const cold = view.startHereStripHTML(items, { data: envelopes(items, READ_EMPTY) }, false);
  assert.match(cold, THREE_DOORS, 'the honestly-cold board still gets its three doors');
  assert.match(cold, /data-action="route" data-route="connections"/, 'door 1 — Capture');
  assert.match(cold, /data-action="open-import"/, 'door 2 — Import CSV');
  assert.match(cold, /data-action="today-open-report"/, 'door 3 — Report');

  // And the boundary is a plain majority of the SETTLED cards, unchanged: two
  // of four live is "healthily populated", one of four is not.
  let flip = 0;
  const half = envelopes(items, () => ((flip += 1) <= 2 ? READ_LIVE : READ_EMPTY));
  assert.strictEqual(view.startHereStripHTML(items, { data: half }, false), '',
    'half live hides it, exactly as the authored threshold always said');
  flip = 0;
  const one = envelopes(items, () => ((flip += 1) <= 1 ? READ_LIVE : READ_EMPTY));
  assert.match(view.startHereStripHTML(items, { data: one }, false), THREE_DOORS,
    'fewer than half live shows it');

  // Edit mode is still an absolute veto, cold or not.
  assert.strictEqual(view.startHereStripHTML(items, { data: envelopes(items, READ_EMPTY) }, true), '',
    'a board being arranged is never the moment to suggest filling it');
});

test('E4: the settle path REPAINTS THE STRIP\'S OWN SLOT — bounded, and not a route render', async () => {
  installWindow();
  const handlers = await loadHandlers();
  const board = await loadBoard();
  const regions = await import(rendererUrl('core/render-regions.js'));
  regions._resetRenderRegionsForTest();
  handlers._resetSettlementForTest();

  let nextRead = Promise.resolve({ read: true, rows: [{ ttl: 'x' }] });
  const late = deferred();
  if (!board.getWidget('strip-late')) {
    board.registerWidget('strip-late', {
      title: 'strip-late', tray: 'strip-late', cat: 'Test', sizes: ['2x1'],
      load: () => nextRead,
      render: () => '<div class="strip-late">body</div>',
    });
  }

  handlers.initBoard({ artists: ARTISTS, activeArtistId: 'a1' });
  await handlers.loadWidgetData();
  handlers.boardActions.add({ dataset: { wid: 'strip-late' } });
  const lateItem = handlers.boardSnapshot().items.find((it) => it.tpl === 'strip-late');
  await handlers.loadWidgetData();
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
  nextRead = late.promise;

  // The paint the app produced — the board, plus the strip's permanent slot.
  const { boardEl, cards } = fakeDoc([lateItem.iid]);
  const slot = { writes: [], set outerHTML(v) { this.writes.push(v); }, get outerHTML() { return ''; } };
  const prevGet = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => (id === 'sa-start-here' ? slot : prevGet(id));
  handlers._notePaintedForTest();
  regions._resetRenderRegionsForTest();

  handlers.invalidateWidgetsByTemplate('strip-late');
  handlers.beginWidgetData();
  assert.strictEqual(slot.writes.length, 0, 'opening the envelope is not itself a paint');

  late.resolve({ read: true, rows: [{ ttl: 'x' }] });
  await late.promise;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(slot.writes.length, 1,
    'the strip slot was repainted exactly once for the flush — the settle path CAN change its verdict');
  assert.match(slot.writes[0], /id="sa-start-here"/,
    'and it was rewritten with its own slot, so the node stays addressable for the next settle');
  assert.strictEqual(boardEl.writes.length, 0,
    'no board rebuild — the strip patch is as bounded as the card patch beside it');
  assert.strictEqual(cards.get(lateItem.iid).writes.length, 1,
    'the card still took its own single leaf patch');
  assert.strictEqual(regions.hasDirtyRegions(), false,
    'no render region was marked dirty by the strip repaint');
  assert.strictEqual(regions.isCommitScheduled(), false,
    'and no route/chrome/overlays commit was armed');

  delete globalThis.document;
});
