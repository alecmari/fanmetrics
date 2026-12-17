'use strict';

// tests/today-board-availability-policy.test.js — the 2026-08-26 Today design
// review's board policy layer (handoff §10.6l.b):
//
//   1. THE 6-RULE AVAILABILITY-GATED BOARD POLICY (board.js §2c). Every card
//      classifies LIVE / EMPTY-HONEST / UNSERVED (`classifyAvailability`).
//      UNSERVED cards collapse into ONE parked strip, never N empty cards.
//      Owner boards never auto-reorder — a card flipping LIVE lands back in
//      the owner's own stock order, never at the front or back of the queue.
//   2. (Movement's H-12 size gate and the Devices setup verb were pinned here
//      until 2026-09-30, when both widgets were cut and deleted.)
//   3. Build-prose → status pill: `gradingPillHTML` (view.js) — covered
//      alongside `boardKickerText`'s trimmed premise in today-screen.test.js;
//      this file does not duplicate that pin.
//   4. Customize-gallery titled-shell preview fallback (dock.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

async function loadBoard() { return import(rendererUrl('screens/today/board.js')); }
async function loadDock() {
  await loadBoard();
  return import(rendererUrl('screens/today/dock.js'));
}
async function loadWorkspace() { return import(rendererUrl('screens/today/workspace.js')); }

// ===========================================================================
// 1a. classifyAvailability / availabilityOf — the pure classification states
// ===========================================================================

test('classifyAvailability: no template resolves → unserved', async () => {
  const { classifyAvailability } = await loadBoard();
  assert.strictEqual(classifyAvailability(null, { iid: 'x#1' }, undefined), 'unserved');
});

test('classifyAvailability: a template with no FR-7 load() is always live', async () => {
  const { classifyAvailability } = await loadBoard();
  const def = { id: 'no-load', render: () => 'x' };
  assert.strictEqual(classifyAvailability(def, { iid: 'x#1' }, undefined), 'live');
  // Even a stray 'loading'-shaped entry cannot park a template that never
  // declared the seam — the entry is not this template's to answer.
  assert.strictEqual(classifyAvailability(def, { iid: 'x#1' }, { phase: 'loading' }), 'live');
});

test('classifyAvailability: entry undefined (dock preview / caller not data-aware) is live, never parked', async () => {
  const { classifyAvailability } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(classifyAvailability(def, { iid: 'x#1' }, undefined), 'live');
});

// ── THE SETTLING SPLIT (perf/first-paint unit, 2026-08-31) ─────────────────
//
// This pair of tests REPLACES a single earlier one that asserted 'loading' and
// 'error' were both 'unserved'. The classification of a SETTLED envelope is
// unchanged — an error parks, `read:false` parks, a phase-less envelope parks —
// but a read that is still IN FLIGHT is now its own class and holds its grid
// slot. board.js §2c "THE SETTLING SPLIT" carries the full reasoning; the short
// version is that Today's route load no longer awaits its widget batch, so the
// 'loading' phase became a state the owner can actually SEE for the first time,
// and pooling it into the parked strip meant every board's first paint was
// fourteen cards collapsed into one strip that then had to be un-parked and
// re-packed fourteen times.
test('classifyAvailability: an in-flight read is `settling` — it holds its slot, it does not park', async () => {
  const { classifyAvailability, isServable } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(classifyAvailability(def, { iid: 'x#1' }, { phase: 'loading' }), 'settling');
  assert.strictEqual(isServable('settling'), true, 'a settling card is still given to the packer');
});

test('classifyAvailability: a settled-but-unanswered envelope is unserved — error, or no phase at all', async () => {
  const { classifyAvailability, isServable } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(classifyAvailability(def, { iid: 'x#1' }, { phase: 'error', error: 'boom' }), 'unserved');
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, {}),
    'unserved',
    'no phase at all is not a read in flight, it is a malformed record — it still parks',
  );
  assert.strictEqual(isServable('unserved'), false);
});

test('classifyAvailability: read:false (the findings-adapter convention) is unserved even at phase ready', async () => {
  const { classifyAvailability } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: false, rows: null } }),
    'unserved',
    'read:false means the roster could not be read at all — the same unanswered fact as loading/error',
  );
});

test('classifyAvailability: read:true with an empty payload is empty — a real "read, and empty" answer', async () => {
  const { classifyAvailability } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: true, rows: [] } }),
    'empty',
  );
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: true, matchup: null } }),
    'empty',
    'a null sub-payload (e.g. matchupSet finding no qualifying pair) is a real empty, not unserved',
  );
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: true, count: 0, id: null, answer: null } }),
    'empty',
  );
});

test('classifyAvailability: read:true with real content is live', async () => {
  const { classifyAvailability } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: true, rows: [{ ttl: 'a finding' }] } }),
    'live',
  );
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: true, crossings: { rows: [{ ttl: 'x' }] } } }),
    'live',
  );
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { read: true, matchup: { of: 10, kind: 'x' } } }),
    'live',
    'a non-null object payload with no `.rows` array is content',
  );
});

test('classifyAvailability: a ready payload with no `read` field is live — the safe default for non-findings shapes', async () => {
  const { classifyAvailability } = await loadBoard();
  const def = { id: 'has-load', load: async () => ({}), render: () => 'x' };
  assert.strictEqual(
    classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: { anything: 'shape' } }),
    'live',
  );
  assert.strictEqual(classifyAvailability(def, { iid: 'x#1' }, { phase: 'ready', value: null }), 'live');
});

// ===========================================================================
// 1b. renderBoardHTML — the parked strip, ordering, and edit-mode isolation
// ===========================================================================

function registerTestWidget(board, tpl, extra = {}) {
  board.registerWidget(tpl, {
    title: tpl,
    tray: tpl,
    cat: 'Test',
    sizes: ['2x1'],
    load: async () => ({}),
    render: () => '<div>' + tpl + '</div>',
    ...extra,
  });
}

test('renderBoardHTML (view mode): unserved cards collapse into ONE parked strip, never N cards', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-live-1');
  registerTestWidget(board, 'pol-empty-1');
  registerTestWidget(board, 'pol-unserved-1');
  registerTestWidget(board, 'pol-unserved-2');

  const live = board.makeItem('pol-live-1', '2x1');
  const empty = board.makeItem('pol-empty-1', '2x1');
  const u1 = board.makeItem('pol-unserved-1', '2x1');
  const u2 = board.makeItem('pol-unserved-2', '2x1');
  const items = [live, empty, u1, u2];

  const data = {
    [live.iid]: { phase: 'ready', value: { read: true, rows: [{ ttl: 'x' }] } },
    [empty.iid]: { phase: 'ready', value: { read: true, rows: [] } },
    // A phase-less envelope: settled-but-unanswered, and still the strip's
    // "in flight" chip state (`parkedStripHTML` marks only phase 'error' as
    // failed). Since the settling split this is the reachable way for a
    // non-failed card to be parked — a literal 'loading' phase now holds its
    // own grid slot instead. See board.js §2c.
    [u1.iid]: {},
    [u2.iid]: { phase: 'error', error: 'boom' },
  };

  const html = board.renderBoardHTML(items, { placed: [], holes: [] }, { editing: false, data, cols: 4 });

  const cardHits = (html.match(/class="wcard" data-wid="/g) || []).length;
  assert.strictEqual(cardHits, 2, 'exactly the live and empty cards draw as their own placed card');

  const stripHits = (html.match(/class="wcard wparked"/g) || []).length;
  assert.strictEqual(stripHits, 1, 'the two unserved cards collapse into exactly ONE parked strip, not two');

  assert.ok(html.includes('data-avail="live"'), 'the live card states its own status');
  assert.ok(html.includes('data-avail="empty"'), 'the empty card states its own status');
  assert.ok(html.includes('pol-unserved-1'), 'the strip names the first parked widget by title');
  assert.ok(html.includes('pol-unserved-2'), 'the strip names the second parked widget by title');
  // ITEM 2.6 FIX: with one loading and one failed widget parked together, the
  // summary states BOTH counts by name — never one blended "have not
  // answered yet" sentence that reads a real failure as an ordinary
  // in-flight read.
  assert.match(html, /1 failed to read and 1 is still in flight/);
});

// ── Item 2.6 (Codex cold-audit, LOW): the parked strip must distinguish a
// genuinely FAILED read from one still LOADING, and must preserve a short,
// escaped error reason per failed chip — `classifyAvailability` pools both
// into 'unserved' for the purpose of deciding which cards leave the grid,
// but that pooling must not erase the distinction once inside the strip.

test('parked strip: a failed chip carries data-state="failed" and its escaped error reason; a loading chip does not', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-failed-1');
  registerTestWidget(board, 'pol-loading-1');
  const failed = board.makeItem('pol-failed-1', '2x1');
  const loading = board.makeItem('pol-loading-1', '2x1');
  const items = [failed, loading];
  const data = {
    [failed.iid]: { phase: 'error', error: 'SQLITE_BUSY: database is locked' },
    [loading.iid]: {}, // settled-but-unanswered — see the settling-split note above
  };

  const html = board.renderBoardHTML(items, { placed: [], holes: [] }, { editing: false, data, cols: 4 });

  assert.match(html, new RegExp('data-wid="' + failed.iid + '"[^>]*data-state="failed"'),
    'the failed widget’s chip is marked failed');
  assert.match(html, new RegExp('data-wid="' + loading.iid + '"[^>]*data-state="loading"'),
    'the loading widget’s chip is marked loading, not failed');
  assert.ok(html.includes('parked-chip--failed'), 'the failed chip carries its own visual class');

  assert.ok(html.includes('SQLITE_BUSY: database is locked'),
    'the failed widget’s reason is preserved, not swallowed by a generic sentence');
  assert.match(html, /1 failed to read and 1 is still in flight/);
});

test('parked strip: an error phase with no error message carries no fabricated reason', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-failed-blank');
  const failed = board.makeItem('pol-failed-blank', '2x1');
  const data = { [failed.iid]: { phase: 'error' } }; // no `error` field at all
  const html = board.renderBoardHTML([failed], { placed: [], holes: [] }, { editing: false, data, cols: 4 });
  assert.ok(html.includes('parked-chip--failed'), 'still marked failed');
  assert.ok(!html.includes('parked-chip-reason'), 'no reason span is printed when none was captured');
  assert.match(html, /1 widget failed to read/);
});

test('parked strip: all-loading and all-failed batches each get their own dedicated sentence', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-loading-only');
  const loading = board.makeItem('pol-loading-only', '2x1');
  const loadingHtml = board.renderBoardHTML([loading], { placed: [], holes: [] },
    { editing: false, data: { [loading.iid]: {} }, cols: 4 });
  assert.match(loadingHtml, /1 widget on this board has not answered yet — the read is still in flight/);
  assert.ok(!loadingHtml.includes('failed'), 'an all-loading batch never mentions failure');

  registerTestWidget(board, 'pol-failed-only');
  const failedOnly = board.makeItem('pol-failed-only', '2x1');
  const failedHtml = board.renderBoardHTML([failedOnly], { placed: [], holes: [] },
    { editing: false, data: { [failedOnly.iid]: { phase: 'error', error: 'timeout' } }, cols: 4 });
  assert.match(failedHtml, /1 widget failed to read/);
  assert.ok(!failedHtml.includes('still in flight'), 'an all-failed batch never claims to still be loading');
});

test('parked strip: a hostile error message is escaped, never live markup', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-failed-xss');
  const failed = board.makeItem('pol-failed-xss', '2x1');
  const data = { [failed.iid]: { phase: 'error', error: '<img src=x onerror=alert(1)>' } };
  const html = board.renderBoardHTML([failed], { placed: [], holes: [] }, { editing: false, data, cols: 4 });
  assert.ok(!/<img\b/i.test(html), 'the injected tag never materializes');
  assert.ok(html.includes('&lt;img src=x'), 'the reason is present, escaped');
});

test('renderBoardHTML (view mode): an all-servable board draws no strip at all', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-live-2');
  const live = board.makeItem('pol-live-2', '2x1');
  const data = { [live.iid]: { phase: 'ready', value: { read: true, rows: [{ ttl: 'x' }] } } };
  const html = board.renderBoardHTML([live], { placed: [], holes: [] }, { editing: false, data, cols: 4 });
  assert.ok(!html.includes('wparked'), 'nothing is parked, so no strip renders');
});

test('renderBoardHTML (view mode): owner order is preserved, and a card flipping LIVE lands back in place', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-a');
  registerTestWidget(board, 'pol-b');
  registerTestWidget(board, 'pol-c');
  const a = board.makeItem('pol-a', '2x1');
  const b = board.makeItem('pol-b', '2x1');
  const c = board.makeItem('pol-c', '2x1');
  const items = [a, b, c]; // the owner's OWN stock order — never rewritten below

  const readyLive = { phase: 'ready', value: { read: true, rows: [{ ttl: 'x' }] } };

  // Pass 1: B has not answered yet.
  const data1 = { [a.iid]: readyLive, [b.iid]: {}, [c.iid]: readyLive };
  const html1 = board.renderBoardHTML(items, { placed: [], holes: [] }, { editing: false, data: data1, cols: 4 });
  const cardOf = (html, iid) => html.indexOf('class="wcard" data-wid="' + iid);
  assert.ok(cardOf(html1, a.iid) < cardOf(html1, c.iid), 'A precedes C while B is parked');
  assert.ok(cardOf(html1, b.iid) < 0, 'B is not drawn as its own PLACED card while parked');
  assert.ok(html1.includes(b.iid), 'B is still named — in the parked strip, whose chip also carries data-wid');

  // Pass 2: B answers with real content — "the merge flip is free by design".
  const data2 = { [a.iid]: readyLive, [b.iid]: readyLive, [c.iid]: readyLive };
  const html2 = board.renderBoardHTML(items, { placed: [], holes: [] }, { editing: false, data: data2, cols: 4 });
  const ia = cardOf(html2, a.iid);
  const ib = cardOf(html2, b.iid);
  const ic = cardOf(html2, c.iid);
  assert.ok(ia >= 0 && ib >= 0 && ic >= 0, 'all three are now drawn as their own cards');
  assert.ok(ia < ib && ib < ic, 'B resumes its OWN stock position between A and C — it neither jumps to the front nor the back');
  assert.ok(!html2.includes('wparked'), 'nothing is parked once every card has answered');
});

test('renderBoardHTML (edit mode): unaffected — every instance still draws its own card, unserved or not', async () => {
  const board = await loadBoard();
  registerTestWidget(board, 'pol-edit-live');
  registerTestWidget(board, 'pol-edit-unserved');
  const live = board.makeItem('pol-edit-live', '2x1');
  const u = board.makeItem('pol-edit-unserved', '2x1');
  const items = [live, u];
  const data = {
    [live.iid]: { phase: 'ready', value: { read: true, rows: [{ ttl: 'x' }] } },
    [u.iid]: { phase: 'loading' },
  };
  // board.js does not re-export pack(); build the packed geometry the same
  // way handlers.js does, importing it directly.
  const { pack } = await import(rendererUrl('screens/today/pack.js'));
  const realPacked = pack(items, 4);
  const html = board.renderBoardHTML(items, realPacked, { editing: true, data, cols: 4 });
  const cardHits = (html.match(/class="wcard" data-wid="/g) || []).length;
  assert.strictEqual(cardHits, 2, 'edit mode draws every instance as its own card — nothing collapses while arranging');
  assert.ok(!html.includes('wparked'), 'edit mode never draws the parked strip');
});

// ===========================================================================
// 2. Movement's H-12 size gate — rowFaceAllowed
// ===========================================================================

// ===========================================================================
// 4. Customize-gallery titled-shell preview fallback
// ===========================================================================

test('previewHTML: a template whose render() throws still shows its titled shell, never a blank tile', async () => {
  const board = await loadBoard();
  const dock = await loadDock();
  board.registerWidget('pol-broken-preview', {
    title: 'Broken Preview Widget',
    tray: 'Broken Preview Widget',
    cat: 'Test',
    sizes: ['2x1'],
    render: () => { throw new Error('boom'); },
  });
  const html = dock.previewHTML('pol-broken-preview', 'hairline');
  assert.ok(html.includes('class="wcard"'), 'the shell still renders');
  assert.ok(html.includes('Broken Preview Widget'), 'the title still identifies which widget this is');
  assert.ok(!/^\s*$/.test(html), 'never a blank tile');
});

// ===========================================================================
// 5. Devices card's visible setup verb
// ===========================================================================
